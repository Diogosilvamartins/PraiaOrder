-- Estorno, contestação e saldo por estorno (RF-15, RF-24, RF-27, RF-31, RF-32, RF-35 e RNF-05). Vale em todos os
-- níveis de proteção. Colunas novas com padrão zero, 1 tabela nova e funções redefinidas com campos a mais.
-- Voltar o app: o saldo por estorno volta a aparecer somado em "Falta".

-- Parte do valor em aberto de uma comanda que voltou a ser devida por devolução.
alter table public.tabs add column refund_due_cents integer not null default 0 check (refund_due_cents >= 0);

-- A devolução informada pelo Mercado Pago não tem excedente, autor nem evidência: tem a cobrança e o pagamento.
alter table public.payment_returns
  add column source text not null default 'manual' check (source in ('manual', 'mercado_pago')),
  add column charge_id uuid references public.online_charges (id),
  alter column excess_id drop not null,
  alter column reason drop not null,
  alter column evidence drop not null,
  alter column created_by drop not null,
  add constraint payment_returns_source_fields check (case source
    when 'manual' then excess_id is not null and reason is not null and evidence is not null and created_by is not null
    else charge_id is not null and payment_id is not null and mp_order_id is null and method = 'mercado_pago' end);
create index payment_returns_charge on public.payment_returns (charge_id) where charge_id is not null;

-- Uma por cobrança: quando a contestação termina, a mesma linha muda. `settled` e `reimbursed` ficam como
-- "concluída, resultado a conferir" (NC-12): nenhum dos dois é contado como perda nem muda saldo.
create table public.charge_disputes (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id),
  tab_id uuid not null,
  charge_id uuid not null unique references public.online_charges (id),
  payment_id uuid not null references public.payments (id),
  cents integer not null check (cents > 0),
  status text not null check (status in ('in_process', 'settled', 'reimbursed')),
  opened_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz,
  check ((status = 'in_process') = (closed_at is null)),
  foreign key (tab_id, establishment_id) references public.tabs (id, establishment_id)
);
create index charge_disputes_establishment on public.charge_disputes (establishment_id, opened_at desc);
create index charge_disputes_tab on public.charge_disputes (tab_id);

alter table public.charge_disputes enable row level security;
alter table public.charge_disputes force row level security;
revoke all on public.charge_disputes from public;
do $$ begin
  execute format('create policy owner_functions on public.charge_disputes to %I using (true) with check (true)', current_user);
end $$;

-- A pendência também nasce ou cresce por estorno.
alter table public.tab_debt_moves
  drop constraint tab_debt_moves_kind_check,
  add constraint tab_debt_moves_kind_check check (kind in
    ('released', 'reverted', 'refunded', 'payment', 'payment_voided', 'written_off', 'recovery', 'recovery_voided'));

-- A devolução por recebimento, sem contar 2 vezes a mesma: a registrada à mão como feita no Mercado Pago é
-- absorvida pelo estorno confirmado. Em dinheiro, cartão ou Pix é outro valor. A linha sem recebimento é o que
-- foi devolvido à mão numa comanda com mais de um recebimento, menos o que os estornos já cobrem.
create function private.tab_returns(target uuid) returns table (payment_id uuid, cents integer)
language sql stable security definer set search_path = '' as $$
  with r as (
    select x.payment_id,
      coalesce(sum(x.cents) filter (where x.source = 'mercado_pago'), 0) as confirmed,
      coalesce(sum(x.cents) filter (where x.source = 'manual' and x.method = 'mercado_pago'), 0) as claimed,
      coalesce(sum(x.cents) filter (where x.source = 'manual' and x.method <> 'mercado_pago'), 0) as other
    from public.payment_returns x where x.tab_id = target and x.mp_order_id is null group by x.payment_id)
  select r.payment_id, (r.other + greatest(r.confirmed, r.claimed))::integer from r where r.payment_id is not null
  union all
  select null::uuid, (r.other + greatest(0, r.claimed
      - (select coalesce(sum(greatest(0, y.confirmed - y.claimed)), 0) from r y where y.payment_id is not null)))::integer
    from r where r.payment_id is null
$$;

-- Igual à anterior, com o devolvido sem repetição.
create or replace function private.tab_settled(target uuid, out returned integer, out destined integer)
language sql stable security definer set search_path = '' as $$
  select
    (select coalesce(sum(r.cents), 0)::integer from private.tab_returns(target) r),
    (select coalesce(-sum(m.cents), 0)::integer from public.tab_excess_moves m
      join public.tab_excess e on e.id = m.excess_id
      where m.tab_id = target and m.kind = 'destined' and e.mp_order_id is null)
$$;

-- Igual à anterior, com o saldo por estorno da comanda aberta.
create or replace function private.tab_money(target uuid)
returns table (total integer, paid integer, refunded integer, reserved integer, available integer,
  refund_due integer, pending integer, loss integer, courtesy integer, excess integer)
language sql stable security definer set search_path = '' as $$
  select v.total, v.paid + z.returned + z.destined, z.returned, r.reserved, greatest(0, v.total - v.paid - r.reserved),
    case when t.status = 'open' then least(t.refund_due_cents, greatest(0, v.total - v.paid)) else 0 end,
    s.pending, s.loss, s.courtesy, greatest(0, v.paid - v.total)
  from public.tabs t
  cross join lateral private.tab_totals(t.id) v
  cross join lateral private.tab_settled(t.id) z
  cross join lateral (select coalesce(sum(x.amount_cents), 0)::integer as reserved
    from public.online_charges x
    where x.tab_id = t.id and x.establishment_id = t.establishment_id and x.status in ('creating', 'pending')) r
  cross join lateral private.debt_split(t.id,
    case when exists (select 1 from public.tab_debts d where d.tab_id = t.id)
      then greatest(0, v.total - v.paid) else 0 end) s
  where t.id = target
$$;

-- Recebimento cobre primeiro o consumo não pago: o saldo por estorno só diminui quando passa a ser maior que
-- tudo o que ainda se deve.
create function private.refund_due_received() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.tabs t set refund_due_cents = least(t.refund_due_cents, greatest(0, v.total - v.paid))
  from private.tab_totals(new.tab_id) v
  where t.id = new.tab_id and t.refund_due_cents > 0;
  return null;
end $$;
create trigger refund_due after insert or update of voided_at on public.payments
  for each row execute function private.refund_due_received();

-- Cancelamento de pedido, e retirada da taxa, abatem primeiro o saldo por estorno.
create function private.refund_due_reduced() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  t public.tabs;
  v record;
  percent integer;
  removed integer := 0;
  decrease integer;
begin
  select * into t from public.tabs where id = case when tg_table_name = 'tabs' then (to_jsonb(new) ->> 'id')::uuid
    else (to_jsonb(new) ->> 'tab_id')::uuid end;
  if t.id is null or t.refund_due_cents = 0 then return null; end if;
  select * into v from private.tab_totals(t.id);
  select coalesce(t.service_percent, e.service_percent) into percent from public.establishments e where e.id = t.establishment_id;
  if tg_table_name = 'tabs' then
    decrease := round(v.subtotal * percent / 100.0);
  else
    removed := (to_jsonb(old) ->> 'total_cents')::integer
      - case when to_jsonb(new) ->> 'status' = 'cancelled' then 0 else (to_jsonb(new) ->> 'total_cents')::integer end;
    decrease := removed + case when t.service_waived then 0
      else round((v.subtotal + removed) * percent / 100.0) - round(v.subtotal * percent / 100.0) end;
  end if;
  update public.tabs set refund_due_cents = greatest(0, least(refund_due_cents - decrease, v.total - v.paid)) where id = t.id;
  return null;
end $$;
create trigger refund_due after update of status, total_cents on public.orders
  for each row when (old.status <> 'cancelled' and (new.status = 'cancelled' or new.total_cents < old.total_cents))
  execute function private.refund_due_reduced();
create trigger refund_due after update of service_waived on public.tabs
  for each row when (new.service_waived and not old.service_waived)
  execute function private.refund_due_reduced();

-- Grava a devolução confirmada e leva o efeito à comanda. Quem chama já travou a comanda e a cobrança.
-- `upto` é o total devolvido da cobrança até agora: repetir, ou um aviso antigo, não soma nada.
create function private.apply_return(target uuid, upto integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  c public.online_charges;
  t public.tabs;
  p public.payments;
  before record;
  after record;
  part integer;
  grew integer;
  debt uuid;
begin
  select * into c from public.online_charges where id = target;
  select * into t from public.tabs where id = c.tab_id;
  select * into p from public.payments where charge_id = c.id and voided_at is null;
  if p.id is null then return; end if;
  select least(upto, p.amount_cents) - coalesce(sum(r.cents), 0) into part
    from public.payment_returns r where r.charge_id = c.id and r.source = 'mercado_pago';
  if part <= 0 then return; end if;

  select * into before from private.tab_totals(t.id);
  insert into public.payment_returns (establishment_id, tab_id, source, charge_id, payment_id, cents, method,
    returned_on, cash_session_id)
  values (c.establishment_id, t.id, 'mercado_pago', c.id, p.id, part, 'mercado_pago',
    (clock_timestamp() at time zone 'America/Sao_Paulo')::date, p.cash_session_id);
  select * into after from private.tab_totals(t.id);
  -- Só a parte que virou dívida: a que reduz excedente não se cobra de novo.
  grew := greatest(0, after.total - after.paid) - greatest(0, before.total - before.paid);
  if grew > 0 then
    if t.status = 'open' then
      update public.tabs set refund_due_cents = refund_due_cents + grew where id = t.id;
    else
      -- A comanda não reabre: a mesa pode já ser de outra pessoa.
      insert into public.tab_debts (establishment_id, tab_id) values (t.establishment_id, t.id) on conflict (tab_id) do nothing;
      select id into debt from public.tab_debts where tab_id = t.id;
      insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, charge_ids, reason)
      values (t.establishment_id, debt, t.id, 'refunded', grew, array[c.id], 'Estorno no Mercado Pago');
    end if;
  end if;
  perform private.sync_excess(t.id);
end $$;

-- Marca de conferência: 1 registro no histórico por motivo, sem mudar o estado.
create function private.mark_charge(target uuid, mark text, origin text) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.online_charges;
begin
  update public.online_charges set review_reason = mark where id = target and review_reason is distinct from mark
  returning * into c;
  if not found then return; end if;
  insert into public.charge_events (establishment_id, tab_id, charge_id, from_state, to_state, origin, reason, actor_id)
  values (c.establishment_id, c.tab_id, c.id, c.state, c.state, origin, mark, private.uid());
end $$;

-- Estorno informado pelo Mercado Pago. `full`: a ordem inteira foi devolvida. No parcial, `returned` é o total já
-- devolvido, e nulo enquanto o valor não for confirmado: aí o saldo não muda e a cobrança é marcada para conferir.
-- Nunca apaga pagamento, reabre comanda nem cria cobrança.
create function private.charge_returned(target uuid, returned integer, full_refund boolean, origin text default 'screen')
returns void
language plpgsql security definer set search_path = '' as $$
declare c public.online_charges;
begin
  select * into c from public.online_charges where id = target;
  if not found then return; end if;
  -- Mesma ordem de travas de `move_charge`: comanda e depois cobrança.
  perform 1 from public.tabs where id = c.tab_id for update;
  select * into c from public.online_charges where id = target for update;

  if c.status <> 'paid' then
    -- Devolvida por inteiro antes de virar pagamento: encerra, sem criar um.
    if full_refund then
      perform private.move_charge(c.id, 'refunded', origin);
      return;
    end if;
    -- Parcial: o pagamento entra pelo valor original.
    perform private.move_charge(c.id, 'approved', origin);
    select * into c from public.online_charges where id = target;
    if c.status <> 'paid' then return; end if;
  end if;

  if full_refund then
    perform private.move_charge(c.id, 'refunded', origin);
    perform private.apply_return(c.id, c.amount_cents);
  else
    perform private.move_charge(c.id, 'partially_refunded', origin);
    if returned is null or returned <= 0 then
      -- Valor já registrado antes continua valendo: nada a conferir de novo.
      if not exists (select 1 from public.payment_returns r where r.charge_id = c.id) then
        perform private.mark_charge(c.id, 'partially_refunded', origin);
      end if;
      return;
    end if;
    perform private.apply_return(c.id, returned);
  end if;
  update public.online_charges set review_reason = null
    where id = c.id and review_reason in ('partially_refunded', 'charged_back');
end $$;

-- Contestação informada pelo Mercado Pago, consultada com a chave do estabelecimento `est`. Sem pagamento
-- registrado, só vira receita se conta recebedora, valor original, número da ordem (se já gravado) e referência
-- conferirem; dado ausente não confere. Devolve `recorded`, `unmatched` (marcada para resolver) ou `unknown`
-- (cobrança que não é daquele estabelecimento: nada muda).
create function private.charge_disputed(target uuid, detail text, est uuid, account text, cents integer,
  order_id text, reference text, approved_at timestamptz default null, origin text default 'screen') returns text
language plpgsql security definer set search_path = '' as $$
declare
  c public.online_charges;
  p public.payments;
  ending constant text := case when detail in ('settled', 'reimbursed') then detail else 'in_process' end;
begin
  select * into c from public.online_charges where id = target and establishment_id = est;
  if not found then return 'unknown'; end if;
  perform 1 from public.tabs where id = c.tab_id for update;
  select * into c from public.online_charges where id = target for update;

  select * into p from public.payments where charge_id = c.id and voided_at is null;
  if p.id is null then
    if c.status = 'paid' or account is null or account is distinct from c.mp_user_id
      or cents is distinct from c.amount_cents or reference is distinct from c.id::text
      or order_id is null or (c.mp_order_id is not null and order_id <> c.mp_order_id) then
      -- Sem resultado, deixa de parecer um Pix a pagar; continua reservada. A encerrada não muda de estado.
      if c.status in ('creating', 'pending') then perform private.move_charge(c.id, 'uncertain', origin); end if;
      perform private.mark_charge(c.id, 'dispute_unmatched', origin);
      return 'unmatched';
    end if;
    perform private.move_charge(c.id, 'approved', origin, null, order_id);
    update public.payments x set settled_at = approved_at where x.charge_id = c.id and x.voided_at is null
    returning x.* into p;
    if p.id is null then raise exception 'a contestação não gerou o pagamento'; end if;
  end if;

  insert into public.charge_disputes as d (establishment_id, tab_id, charge_id, payment_id, cents, status, closed_at)
  values (c.establishment_id, c.tab_id, c.id, p.id, p.amount_cents, ending,
    case when ending <> 'in_process' then clock_timestamp() end)
  -- Só o fim muda a linha: aviso antigo de "em andamento" não a reabre.
  on conflict (charge_id) do update set status = excluded.status, closed_at = excluded.closed_at
    where d.status = 'in_process' and excluded.status <> 'in_process';
  perform private.move_charge(c.id, 'disputed', origin);
  if ending <> 'in_process' then perform private.move_charge(c.id, 'dispute_closed', origin); end if;
  update public.online_charges set review_reason = null
    where id = c.id and review_reason in ('dispute_unmatched', 'charged_back', 'partially_refunded');
  return 'recorded';
end $$;

revoke execute on function private.tab_returns(uuid), private.refund_due_received(), private.refund_due_reduced(),
  private.apply_return(uuid, integer), private.mark_charge(uuid, text, text),
  private.charge_returned(uuid, integer, boolean, text),
  private.charge_disputed(uuid, text, uuid, text, integer, text, text, timestamptz, text) from public;
grant execute on function private.charge_returned(uuid, integer, boolean, text),
  private.charge_disputed(uuid, text, uuid, text, integer, text, text, timestamptz, text) to app_server;


-- Igual à anterior, com a devolução descontada de quem pagou.
create or replace function private.tab_people(target uuid)
  returns table (session_id uuid, name text, cents integer, service integer, paid integer, due integer, cash_for integer)
language sql stable security definer set search_path = '' as $$
  with t as (select x.*, v.subtotal, v.service, greatest(0, v.total - v.paid) as left_cents
      from public.tabs x cross join lateral private.tab_totals(x.id) v where x.id = target and x.spot_id is not null),
  shares as (select s.session_id, sum(s.cents)::bigint as cents from private.tab_shares(target) s group by s.session_id),
  people as (
    select c.id, c.customer_name, c.cash_for_cents, coalesce(s.cents, 0) as cents
    from t join public.customer_sessions c on c.establishment_id = t.establishment_id left join shares s on s.session_id = c.id
    where s.session_id is not null or (t.status = 'open' and c.spot_id = t.spot_id and c.expires_at > now() and c.customer_name is not null)),
  running as (select p.*, sum(p.cents) over (order by p.id) as upto from people p),
  owed as (
    select r.*, case when t.subtotal = 0 then 0 else
        round(t.service * r.upto::numeric / t.subtotal) - round(t.service * (r.upto - r.cents)::numeric / t.subtotal) end::integer as fee,
      ((select coalesce(sum(p.amount_cents), 0) from public.payments p where p.tab_id = target and p.payer_id = r.id and p.voided_at is null)
        - (select coalesce(sum(b.cents), 0) from private.tab_returns(target) b join public.payments p on p.id = b.payment_id
          where p.payer_id = r.id and p.voided_at is null))::integer as paid
    from running r cross join t)
  select o.id, coalesce(o.customer_name, 'Cliente'), o.cents::integer, o.fee, o.paid,
    least(greatest(0, o.cents + o.fee - o.paid), t.left_cents)::integer, o.cash_for_cents
  from owed o cross join t
$$;

-- Só a mesa sem nada a receber além do saldo por estorno e do que já está reservado por cobrança não resolvida.
create or replace function private.releasable(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select t.status = 'open' and t.spot_id is not null and (m.reserved > 0 or m.refund_due > 0)
      and m.available <= m.refund_due and v.total > v.paid
    from public.tabs t cross join lateral private.tab_money(t.id) m cross join lateral private.tab_totals(t.id) v
    where t.id = target), false)
$$;

-- Igual à anterior: a pendência é o que falta, já sem o devolvido.
create or replace function public.release_tab(target uuid, why text, evidence text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare
  t public.tabs;
  note text := nullif(btrim(evidence), '');
  previous jsonb;
  following jsonb;
  owed integer;
  debt uuid;
begin
  select * into t from public.tabs where id = target;
  if not found or not private.has_role(t.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  select * into t from public.tabs where id = target for update;
  -- O papel é lido de novo depois da trava.
  if not private.has_role(t.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  if not private.releasable(target) then return 'stale'; end if;
  if private.safe_text(why) is null or (note is not null and private.safe_text(note) is null) then return 'bad'; end if;
  note := private.safe_text(note);
  select to_jsonb(m) into previous from private.tab_money(target) m;
  select v.total - v.paid into owed from private.tab_totals(target) v;

  -- A trava das mesas vem antes de o fechamento mexer na mesa, na mesma ordem de quem a muda na tela.
  perform private.lock_floor(t.establishment_id);
  update public.tabs x set status = 'closed', closed_at = now(), closed_by = private.uid(),
    service_percent = e.service_percent, bill_requested_at = null, refund_due_cents = 0
  from public.establishments e where x.id = target and e.id = x.establishment_id;
  update public.customer_sessions set expires_at = now() where spot_id = t.spot_id and expires_at > now();
  -- O fechamento marca a mesa como "Paga"; aqui ninguém pagou.
  update public.spots set hold = null, hold_since = now() where id = t.spot_id;
  perform private.offer_spot(t.spot_id);

  insert into public.tab_debts (establishment_id, tab_id) values (t.establishment_id, target) returning id into debt;
  insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, charge_ids, actor_id, actor_role, reason, evidence)
  values (t.establishment_id, debt, target, 'released', owed,
    array(select c.id from public.online_charges c where c.tab_id = target and c.status in ('creating', 'pending') order by c.created_at, c.id),
    private.uid(), private.role_in(t.establishment_id), private.safe_text(why), note);
  select to_jsonb(m) into following from private.tab_money(target) m;
  insert into public.money_actions (establishment_id, tab_id, action, actor_id, actor_role, reason, evidence, cents, values_before, values_after)
  values (t.establishment_id, target, 'tab.release', private.uid(), private.role_in(t.establishment_id),
    private.safe_text(why), note, owed, previous, following);
  return 'ok';
end $$;

-- Igual à anterior, mais `refundDue`.
CREATE OR REPLACE FUNCTION public.list_tabs(est uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'spot', t.spot_name, 'status', t.status, 'waived', t.service_waived,
      'billRequested', t.bill_requested_at is not null,
      'opened', to_char(t.opened_at at time zone 'America/Bahia', 'HH24:MI'),
      'subtotal', v.subtotal, 'service', v.service, 'total', v.total, 'paid', v.paid,
      'debt', case when d.id is not null then w.pending end,
      -- Em separado do consumo não pago: o app não o cobra nem sugere.
      'refundDue', case when t.status = 'open' then least(t.refund_due_cents, greatest(0, v.total - v.paid)) else 0 end,
      'releasable', private.has_role(est, 'owner', 'manager') and private.releasable(t.id),
      'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.product_name, 'quantity', i.quantity,
            'cents', i.unit_price_cents * i.quantity,
            'shares', (select coalesce(jsonb_agg(jsonb_build_object('id', s.session_id, 'cents', s.cents, 'fixed', s.fixed) order by s.session_id), '[]'::jsonb)
              from private.tab_shares(t.id) s where s.item_id = i.id)) order by o.number, i.product_name, i.id)
          from public.orders o join public.order_items i on i.order_id = o.id
          where o.tab_id = t.id and o.status <> 'cancelled'), '[]'::jsonb)
        || coalesce((select jsonb_agg(jsonb_build_object('name', 'Taxa de entrega', 'quantity', 1, 'cents', f.fee_cents))
          from public.orders o join public.deliveries f on f.order_id = o.id where o.tab_id = t.id and o.status <> 'cancelled' and f.fee_cents > 0), '[]'::jsonb),
      'locked', private.split_locked(t.id),
      'people', coalesce((select jsonb_agg(jsonb_build_object('id', p.session_id, 'name', p.name, 'cents', p.cents, 'service', p.service, 'paid', p.paid, 'due', p.due,
            'cashFor', p.cash_for,
            'card', coalesce((select c.wants_card from public.customer_sessions c where c.id = p.session_id), false),
            'wants', (select c.wants_cents from public.customer_sessions c where c.id = p.session_id)) order by p.name, p.session_id) from private.tab_people(t.id) p), '[]'::jsonb),
      'payments', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'method', p.method, 'cents', p.amount_cents, 'received', p.received_cents,
            'payer', (select c.customer_name from public.customer_sessions c where c.id = p.payer_id), 'online', p.charge_id is not null,
            'by', (select f.username from public.profiles f where f.user_id = p.created_by)) order by p.created_at)
          from public.payments p where p.tab_id = t.id and p.voided_at is null), '[]'::jsonb))
      || private.online_notice(t.id, private.has_role(est, 'owner', 'manager'))
    order by t.status desc, t.bill_requested_at nulls last, t.opened_at), '[]'::jsonb)
  from public.tabs t cross join lateral private.tab_totals(t.id) v
  left join public.tab_debts d on d.tab_id = t.id
  cross join lateral private.debt_split(t.id, case when d.id is not null then greatest(0, v.total - v.paid) else 0 end) w
  where t.establishment_id = est and private.has_role(est, 'owner', 'manager', 'cashier', 'waiter')
    and w.loss + w.courtesy = 0
    and (t.status = 'open' or t.closed_at > now() - interval '12 hours' or w.pending > 0)
$function$;

-- Igual à anterior, com a pendência aberta por estorno e a marca de contestação no excedente.
create or replace function public.money_watch(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when private.has_role(est, 'owner', 'manager') then jsonb_build_object(
    'debts', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'tabId', t.id, 'spot', t.spot_name, 'cents', s.pending,
          'minutes', floor(extract(epoch from now() - d.created_at) / 60)::integer, 'since', d.created_at,
          'reason', o.reason, 'evidence', coalesce(o.evidence, 'sem evidência'),
          'by', (select f.username from public.profiles f where f.user_id = o.actor_id),
          'charges', (select count(*) from public.online_charges c where c.tab_id = t.id and c.status in ('creating', 'pending')))
          order by d.created_at, d.id)
        from public.tab_debts d join public.tabs t on t.id = d.tab_id
        cross join lateral private.tab_totals(t.id) v
        cross join lateral private.debt_split(t.id, greatest(0, v.total - v.paid)) s
        cross join lateral (select m.reason, m.evidence, m.actor_id from public.tab_debt_moves m
          where m.debt_id = d.id and m.kind in ('released', 'reverted', 'refunded') order by m.id limit 1) o
        where d.establishment_id = est and s.pending > 0), '[]'::jsonb),
    'excess', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'tabId', t.id, 'spot', t.spot_name, 'cents', x.cents,
          'origin', x.origin,
          -- Devolver um valor em contestação pode custar 2 vezes.
          'disputed', exists (select 1 from public.charge_disputes g where g.tab_id = t.id),
          -- O gerente só registra a devolução no dia do recebimento e com o caixa dele aberto (K2).
          'ownerOnly', not coalesce(private.is_today(p.created_at) and exists (select 1 from public.cash_sessions k
            where k.id = p.cash_session_id and k.closed_at is null), false),
          'minutes', floor(extract(epoch from now() - x.created_at) / 60)::integer, 'since', x.created_at) order by x.created_at, x.id)
        from public.tab_excess x join public.tabs t on t.id = x.tab_id
        left join lateral private.excess_payment(x.id) p on true
        where x.establishment_id = est and x.status = 'open'), '[]'::jsonb),
    'over', coalesce((select jsonb_agg(jsonb_build_object('tabId', t.id, 'spot', t.spot_name, 'cents', v.paid - v.total,
          'minutes', floor(extract(epoch from now() - z.at) / 60)::integer, 'since', z.at) order by z.at, t.id)
        from public.tabs t
        cross join lateral (select max(p.created_at) as at from public.payments p where p.tab_id = t.id and p.voided_at is null) z
        cross join lateral private.tab_totals(t.id) v
        where t.establishment_id = est and z.at is not null and v.paid > v.total
          and not exists (select 1 from public.tab_excess x where x.tab_id = t.id and x.status = 'open' and x.mp_order_id is null)), '[]'::jsonb),
    'decided', coalesce((select jsonb_agg(x.item order by x.at desc) from (
        select a.created_at as at, jsonb_build_object('id', a.id, 'tabId', t.id, 'spot', t.spot_name, 'cents', a.cents,
          'decision', split_part(a.action, '.', 2),
          'minutes', floor(extract(epoch from now() - a.created_at) / 60)::integer, 'since', a.created_at,
          'by', (select f.username from public.profiles f where f.user_id = a.actor_id),
          'reason', a.reason, 'evidence', a.evidence, 'closed', t.status = 'closed',
          'total', m.total, 'paid', m.paid - m.refunded, 'reserved', m.reserved) as item
        from public.money_actions a
        join public.online_charges c on c.id = a.charge_id
        join public.tabs t on t.id = a.tab_id
        cross join lateral private.tab_money(t.id) m
        where a.establishment_id = est
          and ((a.action = 'charge.charged' and c.state = 'approved' and c.confirmed_state is distinct from 'approved')
            or (a.action = 'charge.not_charged' and c.state = 'not_charged'))
          and not exists (select 1 from public.money_actions r where r.reverts = a.id)
        order by a.created_at desc limit 50) x), '[]'::jsonb)) end
$$;

-- Igual à anterior, com os avisos de estorno, contestação e conferência para dono e gerente.
CREATE OR REPLACE FUNCTION public.staff_feed(est uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare mine public.member_role := private.role_in(est); floor boolean; money boolean;
begin
  if mine is null then return null; end if;
  perform private.approve_due(est);
  floor := mine in ('owner', 'manager', 'waiter');
  money := mine in ('owner', 'manager', 'waiter', 'cashier');
  return jsonb_build_object(
    'rev', md5(coalesce((select string_agg(o.id::text || o.status || (select string_agg(i.progress, '' order by i.id)
          from public.order_items i where i.order_id = o.id), ',' order by o.id)
        from public.orders o where o.establishment_id = est and o.created_at > now() - interval '1 day'), '')
      || coalesce((select string_agg(c.id::text || private.call_rings(c.id), ',' order by c.id) from public.waiter_calls c
        where c.establishment_id = est and c.resolved_at is null), '')
      || coalesce((select string_agg(t.id::text || t.status || t.service_waived::text || (t.bill_requested_at is not null)::text
            || (select count(*) from public.payments p where p.tab_id = t.id and p.voided_at is null), ',' order by t.id)
        from public.tabs t where t.establishment_id = est and t.opened_at > now() - interval '1 day'), '')
      || coalesce((select string_agg(p.id::text || coalesce(p.hold, '') || coalesce(p.waiter_id::text, ''), ',' order by p.id) from public.spots p where p.establishment_id = est), '')
      || coalesce((select string_agg(w.id::text || w.status || coalesce(w.spot_id::text, ''), ',' order by w.id)
        from public.waitlist_entries w where money and w.establishment_id = est), '')
      || coalesce((select string_agg(d.order_id::text || d.status || coalesce(d.courier_id::text, ''), ',' order by d.order_id)
        from public.deliveries d where d.establishment_id = est and d.created_at > now() - interval '1 day'), '')
      || coalesce((select string_agg(r.order_id::text || r.status, ',' order by r.order_id) from public.cancel_requests r
        where r.establishment_id = est and r.created_at > now() - interval '1 day'), '')
      || coalesce((select string_agg(s.item_id::text || s.session_id || coalesce(s.amount_cents, -1), ',' order by s.item_id, s.session_id)
        from public.tabs t join public.orders o on o.tab_id = t.id join public.order_items i on i.order_id = o.id join public.item_shares s on s.item_id = i.id
        where money and t.establishment_id = est and t.status = 'open'), '')
      || coalesce((select string_agg(c.id::text || coalesce(c.customer_name, '') || coalesce(c.cash_for_cents, -1) || c.wants_card::text || coalesce(c.wants_cents, -1), ',' order by c.id)
        from public.tabs t join public.customer_sessions c on c.spot_id = t.spot_id and c.expires_at > now()
        where money and t.establishment_id = est and t.status = 'open'), '')
      || coalesce((select string_agg(x.id::text || x.cents, ',' order by x.id) from public.tab_excess x
        where mine in ('owner', 'manager') and x.establishment_id = est and x.status = 'open'), '')
      || coalesce((select string_agg(c.id::text, ',' order by c.id) from public.online_charges c
        where mine in ('owner', 'manager') and c.establishment_id = est and c.status in ('creating', 'pending')
          and private.needs_decision(c.id)), '')
      || coalesce((select string_agg(g.id::text || g.status, ',' order by g.id) from public.charge_disputes g
        where mine in ('owner', 'manager') and g.establishment_id = est), '')
      || coalesce((select string_agg(r.id::text, ',' order by r.id) from public.payment_returns r
        where money and r.establishment_id = est and r.source = 'mercado_pago' and r.created_at > now() - interval '7 days'), '')
      -- O aviso de pagamento em confirmação aparece, muda e some sem ninguém recarregar.
      || coalesce((select string_agg(c.id::text || c.status, ',' order by c.id) from public.online_charges c
        where (money or mine = 'courier') and c.establishment_id = est and c.status in ('creating', 'pending')), '')),
    'alerts', coalesce((select jsonb_agg(a.key) from (
        select 'novo:' || o.id as key from public.orders o where o.establishment_id = est and o.status = 'pending'
          and (floor or exists (select 1 from public.order_items i where i.order_id = o.id and i.station = mine::text))
        union all
        select 'chamada:' || c.id from public.waiter_calls c where floor and c.establishment_id = est and c.resolved_at is null and private.call_rings(c.id)
        union all
        select 'conta:' || t.id from public.tabs t where money and t.establishment_id = est and t.status = 'open' and t.bill_requested_at is not null
        union all
        select 'dinheiro:' || c.id || ':' || c.cash_for_cents from public.tabs t join public.customer_sessions c on c.spot_id = t.spot_id and c.expires_at > now()
          where money and t.establishment_id = est and t.status = 'open' and c.cash_for_cents is not null
        union all
        select 'maquininha:' || c.id from public.tabs t join public.customer_sessions c on c.spot_id = t.spot_id and c.expires_at > now()
          where money and t.establishment_id = est and t.status = 'open' and c.wants_card
        union all
        select 'cancelar:' || o.id from public.cancel_requests r join public.orders o on o.id = r.order_id
          where floor and r.establishment_id = est and r.status = 'waiting' and o.status not in ('delivered', 'cancelled')
        union all
        select 'espera:' || w.id from public.waitlist_entries w where money and w.establishment_id = est and w.status = 'waiting' and w.added_by is null
        union all
        select distinct 'pronto:' || o.id || ':' || i.station from public.orders o join public.order_items i on i.order_id = o.id
          where floor and o.establishment_id = est and o.status not in ('pending', 'delivered', 'cancelled') and i.progress = 'ready'
        union all
        select distinct 'preparar:' || o.id || ':' || i.station from public.orders o join public.order_items i on i.order_id = o.id
          where mine::text = i.station and o.establishment_id = est and o.status in ('preparing', 'ready') and i.progress = 'preparing'
        union all
        select 'levar:' || o.id from public.deliveries d join public.orders o on o.id = d.order_id
          where mine = 'courier' and d.establishment_id = est and d.status = 'waiting' and o.status = 'ready'
        union all
        select 'entrega:' || d.order_id || ':' || d.status from public.deliveries d
          where mine = 'courier' and d.establishment_id = est and d.courier_id = private.uid() and d.status in ('out', 'cancelled') and d.created_at > now() - interval '1 day'
        union all
        select 'resolver:' || c.id from public.online_charges c
          where mine in ('owner', 'manager') and c.establishment_id = est and c.status in ('creating', 'pending')
            and c.intent_id is not null and c.adopted_at is null and private.needs_decision(c.id)
        union all
        select 'excedente:' || x.id from public.tab_excess x
          where mine in ('owner', 'manager') and x.establishment_id = est and x.status = 'open'
        union all
        select 'estorno:' || r.id from public.payment_returns r
          where mine in ('owner', 'manager') and r.establishment_id = est and r.source = 'mercado_pago'
            and r.created_at > now() - interval '7 days'
        union all
        select 'contestacao:' || g.id from public.charge_disputes g
          where mine in ('owner', 'manager') and g.establishment_id = est
            and (g.status = 'in_process' or g.closed_at > now() - interval '7 days')
        union all
        -- Estorno sem valor confirmado e contestação sem correspondência, inclusive de cobrança já encerrada.
        select 'conferir:' || c.id from public.online_charges c
          where mine in ('owner', 'manager') and c.establishment_id = est
            and c.review_reason in ('partially_refunded', 'dispute_unmatched') and c.created_at > now() - interval '180 days'
        union all
        select 'legado:' || est where mine in ('owner', 'manager') and exists (select 1 from public.online_charges c
          where c.establishment_id = est and c.status in ('creating', 'pending')
            and (c.intent_id is null or c.adopted_at is not null) and private.needs_decision(c.id))
      ) a), '[]'::jsonb));
end $function$;
