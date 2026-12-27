-- Pendência financeira, liberação da mesa, reversão da decisão de cobrança e as listas só de leitura
-- (RF-24, RF-27, RF-28, RF-33, RF-45, UI-04 e UI-09). Vale em todos os níveis de proteção.
-- Só acrescenta estruturas e redefine funções. Voltar o app: a comanda liberada aparece como fechada comum,
-- e a pendência fica guardada.

-- Uma por comanda. O valor em aberto não é gravado: é o total menos o pago, calculado na leitura.
create table public.tab_debts (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id),
  tab_id uuid not null unique,
  created_at timestamptz not null default clock_timestamp(),
  unique (id, establishment_id),
  foreign key (tab_id, establishment_id) references public.tabs (id, establishment_id)
);
create index tab_debts_establishment on public.tab_debts (establishment_id, created_at);

-- Lançamentos: o que abriu a pendência e cada dinheiro que entrou ou saiu depois. Só inclusão.
-- `cents` é quanto o lançamento mudou o valor em aberto.
create table public.tab_debt_moves (
  id bigint generated always as identity primary key,
  establishment_id uuid not null references public.establishments (id),
  debt_id uuid not null,
  tab_id uuid not null,
  kind text not null check (kind in ('released', 'reverted', 'payment', 'payment_voided')),
  cents integer not null,
  payment_id uuid references public.payments (id),
  -- Cobranças não resolvidas no momento da liberação.
  charge_ids uuid[] not null default '{}',
  actor_id uuid,
  actor_role public.member_role,
  reason text,
  -- Nula quando a ação dispensa evidência e ninguém informou: a tela mostra "sem evidência".
  evidence text,
  created_at timestamptz not null default clock_timestamp(),
  foreign key (debt_id, establishment_id) references public.tab_debts (id, establishment_id),
  foreign key (tab_id, establishment_id) references public.tabs (id, establishment_id)
);
create index tab_debt_moves_debt on public.tab_debt_moves (debt_id, id);

do $$
declare t text;
begin
  foreach t in array array['tab_debts', 'tab_debt_moves'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public', t);
    execute format('create policy owner_functions on public.%I to %I using (true) with check (true)', t, current_user);
  end loop;
end $$;

create trigger frozen before update or delete on public.tab_debt_moves for each row execute function private.history_frozen();
create trigger frozen_truncate before truncate on public.tab_debt_moves for each statement execute function private.history_frozen();

-- Dinheiro que entra numa comanda com pendência, ou é anulado, vira lançamento na mesma transação.
create function private.debt_payment() returns trigger
language plpgsql security definer set search_path = '' as $$
declare debt uuid; came_in boolean;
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
  insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, payment_id, actor_id)
  values (new.establishment_id, debt, new.tab_id, case when came_in then 'payment' else 'payment_voided' end,
    case when came_in then -new.amount_cents else new.amount_cents end, new.id, private.uid());
  return null;
end $$;
create trigger debt_payment after insert or update of voided_at on public.payments
  for each row execute function private.debt_payment();

-- Igual à anterior, com o valor em aberto das comandas que têm pendência.
create or replace function private.tab_money(target uuid)
returns table (total integer, paid integer, refunded integer, reserved integer, available integer,
  refund_due integer, pending integer, loss integer, courtesy integer, excess integer)
language sql stable security definer set search_path = '' as $$
  select v.total, v.paid, z.refunded, r.reserved, greatest(0, v.total - (v.paid - z.refunded) - r.reserved),
    0,
    case when exists (select 1 from public.tab_debts d where d.tab_id = t.id)
      then greatest(0, v.total - (v.paid - z.refunded)) else 0 end,
    0, 0, greatest(0, v.paid - z.refunded - v.total)
  from public.tabs t
  cross join lateral private.tab_totals(t.id) v
  cross join (select 0 as refunded) z
  cross join lateral (select coalesce(sum(x.amount_cents), 0)::integer as reserved
    from public.online_charges x
    where x.tab_id = t.id and x.establishment_id = t.establishment_id and x.status in ('creating', 'pending')) r
  where t.id = target
$$;

-- Só a mesa com tudo o que falta já reservado por cobrança não resolvida. Havendo disponível, recebe-se antes.
create function private.releasable(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select t.status = 'open' and t.spot_id is not null and m.reserved > 0 and m.available = 0 and m.total > m.paid
    from public.tabs t cross join lateral private.tab_money(t.id) m where t.id = target), false)
$$;

-- Encerra a comanda sem pagamento, guarda a pendência nela e deixa a mesa livre. A cobrança segue em conciliação.
create function public.release_tab(target uuid, why text, evidence text default null) returns text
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
  select to_jsonb(m), m.total - m.paid into previous, owed from private.tab_money(target) m;

  -- A trava das mesas vem antes de o fechamento mexer na mesa, na mesma ordem de quem a muda na tela.
  perform private.lock_floor(t.establishment_id);
  update public.tabs x set status = 'closed', closed_at = now(), closed_by = private.uid(),
    service_percent = e.service_percent, bill_requested_at = null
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

-- Comanda com pendência não volta a abrir: a mesa pode já ser de outra pessoa.
create or replace function public.reopen_tab(target uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare t public.tabs := private.lock_tab(target);
begin
  if t.id is null or not private.has_role(t.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  if t.status <> 'closed' or exists (select 1 from public.tabs where spot_id = t.spot_id and status = 'open')
    or exists (select 1 from public.tab_debts d where d.tab_id = target) then return 'stale'; end if;
  update public.tabs set status = 'open', closed_at = null, closed_by = null, service_percent = null where id = target;
  return 'ok';
end $$;

-- Comanda com pendência não é conta paga.
create or replace function private.session_paid(hash text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.customer_sessions s join public.tabs t on t.spot_id = s.spot_id
    where s.token_hash = hash and t.status = 'closed' and t.closed_at = s.expires_at
      and not exists (select 1 from public.tab_debts d where d.tab_id = t.id))
$$;

create or replace function private.session_receipt(hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'name', e.name, 'legalName', coalesce(p.legal_name, ''), 'cnpj', case when length(p.document) = 14 then p.document end,
    'address', coalesce(p.address, ''), 'whatsapp', p.whatsapp,
    'spot', t.spot_name, 'customer', s.customer_name,
    'at', to_char(t.closed_at at time zone 'America/Bahia', 'DD/MM/YYYY HH24:MI'),
    'orders', coalesce((select jsonb_agg(o.number order by o.number) from public.orders o where o.tab_id = t.id and o.status <> 'cancelled'), '[]'::jsonb),
    'lines', coalesce((select jsonb_agg(jsonb_build_object('name', x.name, 'quantity', x.quantity, 'cents', x.cents) order by x.name, x.cents)
      from (select i.product_name as name, sum(i.quantity)::integer as quantity, sum(i.unit_price_cents * i.quantity)::integer as cents
        from public.order_items i join public.orders o on o.id = i.order_id
        where o.tab_id = t.id and o.status <> 'cancelled' group by i.product_name, i.unit_price_cents) x), '[]'::jsonb),
    'subtotal', v.subtotal, 'service', v.service, 'total', v.total,
    'payments', coalesce((select jsonb_agg(jsonb_build_object('method', coalesce(y.card_kind, y.method), 'cents', y.amount_cents, 'received', y.received_cents)
        order by y.created_at, y.id) from public.payments y where y.tab_id = t.id and y.voided_at is null), '[]'::jsonb))
  from public.customer_sessions s
  join public.tabs t on t.spot_id = s.spot_id and t.status = 'closed' and t.closed_at = s.expires_at
  join public.establishments e on e.id = t.establishment_id
  left join public.establishment_profiles p on p.establishment_id = e.id
  cross join lateral private.tab_totals(t.id) v
  where s.token_hash = hash and not exists (select 1 from public.tab_debts d where d.tab_id = t.id)
  order by t.closed_at desc limit 1
$$;

-- Igual à anterior, mais `debt` (valor em aberto de uma pendência, 0 se quitada, nulo sem pendência) e
-- `releasable`, que só vale para dono e gerente.
-- A comanda com pendência aberta continua na lista depois das 12 horas.
create or replace function public.list_tabs(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'spot', t.spot_name, 'status', t.status, 'waived', t.service_waived,
      'billRequested', t.bill_requested_at is not null,
      'opened', to_char(t.opened_at at time zone 'America/Bahia', 'HH24:MI'),
      'subtotal', v.subtotal, 'service', v.service, 'total', v.total, 'paid', v.paid,
      'debt', case when d.id is not null then greatest(0, v.total - v.paid) end,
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
    order by t.status desc, t.bill_requested_at nulls last, t.opened_at), '[]'::jsonb)
  from public.tabs t cross join lateral private.tab_totals(t.id) v
  left join public.tab_debts d on d.tab_id = t.id
  where t.establishment_id = est and private.has_role(est, 'owner', 'manager', 'cashier', 'waiter')
    and (t.status = 'open' or t.closed_at > now() - interval '12 hours' or (d.id is not null and v.total > v.paid))
$$;

revoke execute on function private.debt_payment(), private.releasable(uuid), public.release_tab(uuid, text, text) from public;
grant execute on function public.release_tab(uuid, text, text) to app_user;

-- Reversão de uma decisão de cobrança (RF-33). Nada do que foi gravado é apagado.
alter table public.money_actions add column reverts uuid references public.money_actions (id);
create unique index money_actions_reverted on public.money_actions (reverts) where reverts is not null;

-- Igual à anterior, com 3 mudanças: a reversão (`manual` + `reverted`) devolve a cobrança decidida à conciliação
-- e anula o pagamento da decisão; o crédito posterior reativa a mesma linha; e a confirmação do Mercado Pago de
-- uma cobrança já dada como "cobrado" fica registrada, para não ser revertida.
create or replace function private.move_charge(target uuid, to_state text, origin text, reason text default null,
  order_id text default null, code text default null) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  c public.online_charges;
  unresolved constant text[] := array['creating', 'waiting_pix', 'in_review', 'uncertain'];
  reverting constant boolean := coalesce(origin = 'manual' and reason = 'reverted', false);
  changed boolean;
  marked boolean;
  allowed boolean;
begin
  if to_state is null or to_state not in ('creating', 'waiting_pix', 'in_review', 'uncertain', 'approved', 'refused', 'cancelled',
    'expired', 'not_sent', 'not_charged', 'refunded', 'partially_refunded', 'disputed', 'dispute_closed') then
    raise exception 'estado de cobrança inválido';
  end if;
  select * into c from public.online_charges where id = target;
  if not found then return false; end if;
  -- Mesma ordem de travas de quem recebe na mão: primeiro a comanda.
  perform 1 from public.tabs where id = c.tab_id for update;
  select * into c from public.online_charges where id = target for update;

  changed := c.state is distinct from to_state;
  allowed := coalesce(case
    -- Só uma decisão manual se desfaz: crédito confirmado pelo Mercado Pago, não.
    when reverting then c.state in ('approved', 'not_charged') and c.confirmed_state is distinct from 'approved'
      and to_state in ('waiting_pix', 'in_review', 'uncertain')
    when not changed then true
    -- Crédito confirmado vale a partir de qualquer estado; o que já virou pagamento não se repete.
    when to_state = 'approved' then c.status <> 'paid'
    when to_state = 'waiting_pix' then c.kind = 'pix' and c.state in ('creating', 'uncertain')
    when to_state = 'in_review' then c.state in ('creating', 'waiting_pix', 'uncertain')
    when to_state = 'uncertain' then c.state = any (unresolved)
    when to_state in ('refused', 'cancelled', 'expired') then c.state = any (unresolved)
    when to_state = 'not_sent' then c.state = 'creating'
    when to_state = 'not_charged' then origin = 'manual' and c.state = any (unresolved)
      and c.state <> 'in_review' and c.confirmed_state is distinct from 'in_review'
    when to_state = 'refunded' then c.state = any (unresolved) or c.state in ('approved', 'partially_refunded')
    when to_state = 'partially_refunded' then c.state = 'approved'
    when to_state = 'disputed' then c.status = 'paid' and c.state in ('approved', 'partially_refunded', 'refunded')
    when to_state = 'dispute_closed' then c.state = 'disputed'
  end, false);
  if not allowed then return false; end if;

  marked := coalesce(to_state = 'uncertain' and reason in ('partially_refunded', 'charged_back')
    and c.review_reason is distinct from reason, false);

  update public.online_charges x set
    state = to_state,
    state_at = case when changed then now() else x.state_at end,
    confirmed_state = case
      when to_state = 'approved' and origin <> 'manual' then 'approved'
      when changed and origin <> 'manual' and to_state not in ('uncertain', 'not_sent', 'not_charged') then to_state
      else x.confirmed_state end,
    review_reason = case when marked then reason else x.review_reason end,
    mp_order_id = coalesce(x.mp_order_id, order_id),
    qr_code = coalesce(x.qr_code, code),
    checked_at = case when reverting then null else x.checked_at end,
    retry_at = case when reverting then null else x.retry_at end,
    status = case
      when not reverting and (to_state = 'approved' or x.status = 'paid') then 'paid'
      when not changed and order_id is null then x.status
      when to_state = any (unresolved) then case when coalesce(x.mp_order_id, order_id) is null then 'creating' else 'pending' end
      else 'ended' end
  where x.id = target;

  if reverting then
    update public.payments set voided_at = now(), voided_by = private.uid() where charge_id = c.id and voided_at is null;
  elsif to_state = 'approved' and changed then
    -- `charge_id` é único: depois de uma reversão, o mesmo pagamento volta a valer.
    insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, charge_id, payer_id)
    values (c.establishment_id, c.tab_id, c.kind, c.amount_cents, c.id, c.id, c.session_id)
    on conflict (charge_id) do update set voided_at = null, voided_by = null;
    if exists (select 1 from public.tabs where id = c.tab_id and status = 'open') then perform private.close_if_paid(c.tab_id); end if;
  end if;

  if not (changed or marked) then return false; end if;
  insert into public.charge_events (establishment_id, tab_id, charge_id, from_state, to_state, origin, reason, actor_id)
  values (c.establishment_id, c.tab_id, c.id, c.state, to_state, origin, reason, private.uid());
  return true;
end $$;

-- Desfaz o efeito de uma decisão registrada. Nesta versão, só decisão de cobrança. Não reabre comanda.
create function public.revert_action(target uuid, why text, evidence text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  a public.money_actions;
  c public.online_charges;
  t public.tabs;
  p public.payments;
  back text;
  previous jsonb;
  following jsonb;
  owed integer;
  debt uuid;
begin
  select * into a from public.money_actions where id = target;
  if not found or not private.has_role(a.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  if a.action not in ('charge.charged', 'charge.not_charged') then return 'bad'; end if;
  -- Mesma ordem de travas de `move_charge`: comanda e depois cobrança.
  select * into t from public.tabs where id = a.tab_id for update;
  select * into c from public.online_charges where id = a.charge_id for update;
  -- O papel é lido de novo depois das travas.
  if not private.has_role(a.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  if exists (select 1 from public.money_actions x where x.reverts = target)
    or not coalesce(case a.action
      when 'charge.charged' then c.state = 'approved' and c.confirmed_state is distinct from 'approved'
      else c.state = 'not_charged' end, false) then
    return 'stale';
  end if;
  -- Anular o recebimento tem os limites de qualquer estorno: o gerente, só no dia e com o caixa original aberto.
  select * into p from public.payments where charge_id = c.id and voided_at is null for update;
  if found and not private.may_refund(a.establishment_id, p.created_at, p.cash_session_id) then
    perform private.log_money(a.establishment_id, 'payment.void_denied', jsonb_build_object('payment_id', p.id,
      'cents', p.amount_cents, 'cash_session_id', p.cash_session_id, 'reason', private.safe_text(why),
      'result', 'forbidden', 'before', 'received', 'after', 'received'));
    return 'forbidden';
  end if;
  if private.safe_text(why) is null or private.safe_text(evidence) is null then return 'bad'; end if;

  back := case
    when c.mp_order_id is null then 'uncertain'
    when c.kind = 'pix' then 'waiting_pix'
    when (select e.from_state from public.charge_events e where e.charge_id = c.id and e.origin = 'manual' and e.to_state = c.state
      order by e.id desc limit 1) = 'in_review' then 'in_review'
    else 'uncertain' end;
  select to_jsonb(m) into previous from private.tab_money(c.tab_id) m;
  if not private.move_charge(c.id, back, 'manual', 'reverted') then
    raise exception 'a reversão não se aplica ao estado da cobrança';
  end if;
  -- Comanda fechada que voltou a dever ganha a pendência. A que já tem recebeu o lançamento com a anulação.
  if t.status = 'closed' and not exists (select 1 from public.tab_debts d where d.tab_id = t.id) then
    select v.total - v.paid into owed from private.tab_totals(t.id) v;
    if owed > 0 then
      insert into public.tab_debts (establishment_id, tab_id) values (t.establishment_id, t.id) returning id into debt;
      insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, charge_ids, actor_id, actor_role, reason, evidence)
      values (t.establishment_id, debt, t.id, 'reverted', owed, array[c.id], private.uid(), private.role_in(t.establishment_id),
        private.safe_text(why), private.safe_text(evidence));
    end if;
  end if;
  select to_jsonb(m) into following from private.tab_money(c.tab_id) m;
  insert into public.money_actions (establishment_id, tab_id, charge_id, action, actor_id, actor_role, reason, evidence,
    cents, values_before, values_after, reverts)
  values (a.establishment_id, a.tab_id, a.charge_id, 'charge.reverted', private.uid(), private.role_in(a.establishment_id),
    private.safe_text(why), private.safe_text(evidence), c.amount_cents, previous, following, target);
  return 'ok';
end $$;

revoke execute on function public.revert_action(uuid, text, text) from public;
grant execute on function public.revert_action(uuid, text, text) to app_user;

-- Pendências abertas, comandas com pago acima do total e decisões que ainda podem ser revertidas, para dono e gerente.
-- Só leitura. `minutes` é a idade. Para os outros perfis, nulo.
create function public.money_watch(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when private.has_role(est, 'owner', 'manager') then jsonb_build_object(
    'debts', coalesce((select jsonb_agg(jsonb_build_object('tabId', t.id, 'spot', t.spot_name, 'cents', v.total - v.paid,
          'minutes', floor(extract(epoch from now() - d.created_at) / 60)::integer, 'since', d.created_at,
          'reason', o.reason, 'evidence', coalesce(o.evidence, 'sem evidência'),
          'by', (select f.username from public.profiles f where f.user_id = o.actor_id),
          'charges', (select count(*) from public.online_charges c where c.tab_id = t.id and c.status in ('creating', 'pending')))
          order by d.created_at, d.id)
        from public.tab_debts d join public.tabs t on t.id = d.tab_id
        cross join lateral private.tab_totals(t.id) v
        cross join lateral (select m.reason, m.evidence, m.actor_id from public.tab_debt_moves m
          where m.debt_id = d.id and m.kind in ('released', 'reverted') order by m.id limit 1) o
        where d.establishment_id = est and v.total > v.paid), '[]'::jsonb),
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

revoke execute on function public.money_watch(uuid) from public;
grant execute on function public.money_watch(uuid) to app_user;
