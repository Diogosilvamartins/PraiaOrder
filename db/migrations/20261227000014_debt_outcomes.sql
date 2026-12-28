-- Baixa classificada e recuperação de pendência (RF-24, RF-43, RF-44, RF-45 e RNF-05). Vale em todos os níveis
-- de proteção. Só acrescenta estruturas e redefine funções. Voltar o app: as baixas continuam registradas, sem ação.

-- Data de aprovação informada pelo Mercado Pago. Nula enquanto o app não a lê: vale a data do registro.
alter table public.payments add column settled_at timestamptz;

-- `written_off_cents` é quanto o lançamento mudou o valor baixado, na classificação `classification`.
-- `written_off` é a baixa; `recovery`, o dinheiro que entrou de um valor baixado.
alter table public.tab_debt_moves
  add column classification text check (classification in ('prejuizo', 'cortesia')),
  add column written_off_cents integer not null default 0,
  add constraint tab_debt_moves_classified check ((classification is null) = (written_off_cents = 0)),
  drop constraint tab_debt_moves_kind_check,
  add constraint tab_debt_moves_kind_check check (kind in
    ('released', 'reverted', 'payment', 'payment_voided', 'written_off', 'recovery', 'recovery_voided'));

-- Divide o que a comanda ainda não recebeu (`owed`) entre pendente, prejuízo e cortesia. Cancelar um pedido
-- depois da baixa pode deixar o baixado maior que o devido: nenhum dos três passa dele.
create function private.debt_split(target uuid, owed integer, out pending integer, out loss integer, out courtesy integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  select coalesce(sum(m.written_off_cents) filter (where m.classification = 'prejuizo'), 0),
    coalesce(sum(m.written_off_cents) filter (where m.classification = 'cortesia'), 0)
    into loss, courtesy from public.tab_debt_moves m where m.tab_id = target;
  loss := least(greatest(loss, 0), owed);
  courtesy := least(greatest(courtesy, 0), owed - loss);
  pending := owed - loss - courtesy;
end $$;

-- Igual à anterior, com prejuízo e cortesia fora do pendente.
create or replace function private.tab_money(target uuid)
returns table (total integer, paid integer, refunded integer, reserved integer, available integer,
  refund_due integer, pending integer, loss integer, courtesy integer, excess integer)
language sql stable security definer set search_path = '' as $$
  select v.total, v.paid, z.refunded, r.reserved, greatest(0, v.total - (v.paid - z.refunded) - r.reserved),
    0, s.pending, s.loss, s.courtesy, greatest(0, v.paid - z.refunded - v.total)
  from public.tabs t
  cross join lateral private.tab_totals(t.id) v
  cross join (select 0 as refunded) z
  cross join lateral (select coalesce(sum(x.amount_cents), 0)::integer as reserved
    from public.online_charges x
    where x.tab_id = t.id and x.establishment_id = t.establishment_id and x.status in ('creating', 'pending')) r
  cross join lateral private.debt_split(t.id,
    case when exists (select 1 from public.tab_debts d where d.tab_id = t.id)
      then greatest(0, v.total - (v.paid - z.refunded)) else 0 end) s
  where t.id = target
$$;

-- Igual à anterior, mais a recuperação: o dinheiro reduz primeiro o pendente e depois o baixado, na
-- classificação da baixa mais antiga. Recebido na mão nunca reduz cortesia; crédito do Mercado Pago reduz.
-- A anulação desfaz exatamente o que aquele pagamento tinha feito.
create or replace function private.debt_payment() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  debt uuid;
  came_in boolean;
  rest integer;
  part integer;
  s record;
  w record;
begin
  select id into debt from public.tab_debts where tab_id = new.tab_id;
  if not found then return null; end if;
  if tg_op = 'INSERT' then
    came_in := new.voided_at is null;
  elsif (old.voided_at is null) = (new.voided_at is null) then
    return null;
  else
    came_in := new.voided_at is null;
  end if;

  if not came_in then
    insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, written_off_cents, classification, payment_id, actor_id)
    select new.establishment_id, debt, new.tab_id, case when m.classification is null then 'payment_voided' else 'recovery_voided' end,
      -sum(m.cents), -sum(m.written_off_cents), m.classification, new.id, private.uid()
    from public.tab_debt_moves m where m.payment_id = new.id
    group by m.classification having sum(m.cents) <> 0 or sum(m.written_off_cents) <> 0;
    -- Recebido antes de a pendência existir: não há lançamento para desfazer.
    if not exists (select 1 from public.tab_debt_moves m where m.payment_id = new.id) then
      insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, payment_id, actor_id)
      values (new.establishment_id, debt, new.tab_id, 'payment_voided', new.amount_cents, new.id, private.uid());
    end if;
    return null;
  end if;

  -- Como estava antes deste pagamento.
  select x.* into s from private.tab_totals(new.tab_id) v
  cross join lateral private.debt_split(new.tab_id, greatest(0, v.total - (v.paid - new.amount_cents))) x;
  rest := new.amount_cents - least(new.amount_cents, s.pending);
  for w in
    select m.classification from public.tab_debt_moves m
    where m.tab_id = new.tab_id and m.classification is not null and (new.charge_id is not null or m.classification = 'prejuizo')
    group by m.classification order by min(m.id)
  loop
    part := least(rest, case w.classification when 'prejuizo' then s.loss else s.courtesy end);
    continue when part <= 0;
    insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, written_off_cents, classification, payment_id, actor_id)
    values (new.establishment_id, debt, new.tab_id, 'recovery', 0, -part, w.classification, new.id, private.uid());
    rest := rest - part;
  end loop;
  -- O que não saiu de um valor baixado é recebimento comum, inclusive o que passar do devido.
  part := least(new.amount_cents, s.pending) + rest;
  if part > 0 then
    insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, payment_id, actor_id)
    values (new.establishment_id, debt, new.tab_id, 'payment', -part, new.id, private.uid());
  end if;
  return null;
end $$;

-- Encerra a pendência sem registrar pagamento. A classificação não muda depois: para corrigir, reverte-se a baixa.
create function public.write_off_debt(target uuid, category text, why text, evidence text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  d public.tab_debts;
  previous jsonb;
  following jsonb;
  owed integer;
  held integer;
begin
  select * into d from public.tab_debts where id = target;
  if not found or not private.has_role(d.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  perform 1 from public.tabs where id = d.tab_id for update;
  -- O papel é lido de novo depois da trava.
  if not private.has_role(d.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  if category is null or category not in ('prejuizo', 'cortesia')
    or private.safe_text(why) is null or private.safe_text(evidence) is null then return 'bad'; end if;
  select to_jsonb(m), m.pending, m.reserved into previous, owed, held from private.tab_money(d.tab_id) m;
  -- Cobrança sem resultado precisa antes da decisão.
  if held > 0 or owed <= 0 then return 'stale'; end if;

  insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, written_off_cents, classification,
    actor_id, actor_role, reason, evidence)
  values (d.establishment_id, d.id, d.tab_id, 'written_off', -owed, owed, category,
    private.uid(), private.role_in(d.establishment_id), private.safe_text(why), private.safe_text(evidence));
  select to_jsonb(m) into following from private.tab_money(d.tab_id) m;
  insert into public.money_actions (establishment_id, tab_id, action, actor_id, actor_role, reason, evidence, cents, values_before, values_after)
  values (d.establishment_id, d.tab_id, 'debt.write_off', private.uid(), private.role_in(d.establishment_id),
    private.safe_text(why), private.safe_text(evidence), owed, previous, following);
  return 'ok';
end $$;

-- Recebimento na mão de uma pendência aberta ou baixada como prejuízo, na comanda original e sem reabri-la.
-- `key` repetida devolve `ok` sem receber de novo.
create function public.receive_debt(target uuid, pay_method text, cents integer, key uuid, why text, evidence text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  d public.tab_debts;
  previous jsonb;
  following jsonb;
  open_cents integer;
  held integer;
begin
  select * into d from public.tab_debts where id = target;
  if not found or not private.has_role(d.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  perform 1 from public.tabs where id = d.tab_id for update;
  if not private.has_role(d.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  if exists (select 1 from public.payments p where p.tab_id = d.tab_id and p.request_key = key) then return 'ok'; end if;
  if key is null or cents is null or cents <= 0 or pay_method is null or pay_method not in ('cash', 'card', 'pix')
    or private.safe_text(why) is null or private.safe_text(evidence) is null then return 'bad'; end if;
  select to_jsonb(m), m.pending + m.loss, m.reserved into previous, open_cents, held from private.tab_money(d.tab_id) m;
  if held > 0 or open_cents <= 0 then return 'stale'; end if;
  if cents > open_cents then return 'bad'; end if;

  insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by)
  values (d.establishment_id, d.tab_id, pay_method, cents, key, private.uid());
  select to_jsonb(m) into following from private.tab_money(d.tab_id) m;
  insert into public.money_actions (establishment_id, tab_id, action, actor_id, actor_role, reason, evidence, cents, values_before, values_after)
  values (d.establishment_id, d.tab_id, 'debt.receive', private.uid(), private.role_in(d.establishment_id),
    private.safe_text(why), private.safe_text(evidence), cents, previous, following);
  return 'ok';
end $$;

-- Igual à anterior (`20261227000011_staff_notice`), com o pendente sem o que foi baixado. A comanda baixada sai da
-- lista: não é pendência nem conta paga.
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

-- Igual à anterior, com `id` da pendência (é o que se baixa ou recebe) e só o valor ainda pendente.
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
          where m.debt_id = d.id and m.kind in ('released', 'reverted') order by m.id limit 1) o
        where d.establishment_id = est and s.pending > 0), '[]'::jsonb),
    'over', coalesce((select jsonb_agg(jsonb_build_object('tabId', t.id, 'spot', t.spot_name, 'cents', v.paid - v.total,
          'minutes', floor(extract(epoch from now() - z.at) / 60)::integer, 'since', z.at) order by z.at, t.id)
        from public.tabs t
        cross join lateral (select max(p.created_at) as at from public.payments p where p.tab_id = t.id and p.voided_at is null) z
        cross join lateral private.tab_totals(t.id) v
        where t.establishment_id = est and z.at is not null and v.paid > v.total), '[]'::jsonb),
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

revoke execute on function private.debt_split(uuid, integer), public.write_off_debt(uuid, text, text, text),
  public.receive_debt(uuid, text, integer, uuid, text, text) from public;
grant execute on function public.write_off_debt(uuid, text, text, text),
  public.receive_debt(uuid, text, integer, uuid, text, text) to app_user;
