-- Checkout do PDV. Uma parcela por pedido, sem criar sessão de cliente ou recebimento manual.
alter table public.payment_intents add column pdv_order_id uuid unique references public.orders(id);

create or replace function public.pdv_sale(est uuid, key uuid, items jsonb, order_note text, target uuid, place text, pay_method text, cents integer, handed boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  o public.orders; t public.tabs; v record; label text := btrim(place); percent integer;
  subtotal integer; amount integer; due integer; done boolean := false;
begin
  if not private.has_role(est, 'owner', 'manager', 'cashier')
    -- O garçom só lança para o preparo, na conta de uma mesa: não recebe, não vende no balcão nem marca como entregue.
    and not (private.has_role(est, 'waiter') and pay_method is null and target is not null and handed is false) then
    return jsonb_build_object('error', 'forbidden'); end if;
  if key is null or jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 30
    or (pay_method is not null and pay_method not in ('cash', 'pix', 'credit', 'debit', 'online')) or (pay_method is null and target is null)
    or (target is null and (label is null or char_length(label) not between 1 and 40)) then
    return jsonb_build_object('error', 'invalid');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(key::text, 3));
  select * into o from public.orders x where x.establishment_id = est and x.idempotency_key = key and x.created_by is not null;
  if found then
    if (pay_method is not distinct from 'online') <> exists (select 1 from public.payment_intents i where i.pdv_order_id = o.id)
      or (pay_method = 'online' and o.created_by is distinct from private.uid()) then
      return jsonb_build_object('error', 'invalid');
    end if;
    return jsonb_build_object('number', o.number, 'cents', cents, 'closed', (select x.status = 'closed' from public.tabs x where x.id = o.tab_id));
  end if;
  if pay_method is not null and not exists (select 1 from public.cash_sessions c where c.establishment_id = est and c.closed_at is null) then
    return jsonb_build_object('error', 'cash_closed');
  end if;

  if pay_method = 'online' then
    if handed is not false or cents is null or cents not between 1 and 100000000 then
      return jsonb_build_object('error', 'invalid');
    end if;
    perform 1 from public.payment_accounts a where a.establishment_id = est for share;
    if not found then return jsonb_build_object('error', 'offline'); end if;
  end if;
  if target is not null then
    perform private.lock_floor(est);
    select 'Mesa ' || p.label || ' (' || s.name || ')' into label
      from public.spots p join public.sectors s on s.id = p.sector_id where p.id = target and p.establishment_id = est and p.active;
    if label is null then return jsonb_build_object('error', 'gone'); end if;
    while t.id is null loop
      insert into public.tabs (establishment_id, spot_id, spot_name) values (est, target, label)
        on conflict (spot_id) where status = 'open' do nothing;
      select * into t from public.tabs x where x.spot_id = target and x.status = 'open' for update;
    end loop;
    perform private.occupy_spot(target);
  else
    insert into public.tabs (establishment_id, spot_name, service_waived) values (est, label, true) returning * into t;
  end if;

  -- Quem vende já é da equipe: não espera aprovação e vai direto para o preparo.
  insert into public.orders (establishment_id, idempotency_key, number, spot_name, total_cents, note, tab_id, status, created_by, approved_by, approved_at)
  values (est, key, private.next_order_number(est), label, 0, left(btrim(coalesce(order_note, '')), 200), t.id,
    case when handed then 'delivered' else 'preparing' end, private.uid(), private.uid(), now())
  returning * into o;
  subtotal := private.fill_order(o.id, est, items);
  update public.order_items set progress = case when handed then 'delivered' else 'preparing' end,
    ready_at = case when handed then now() end, ready_by = case when handed then private.uid() end,
    delivered_at = case when handed then now() end, delivered_by = case when handed then private.uid() end
  where order_id = o.id;

  select e.service_percent into percent from public.establishments e where e.id = est;
  amount := subtotal + case when t.service_waived then 0 else round(subtotal * percent / 100.0)::integer end;
  if amount is distinct from cents then raise exception 'preco' using errcode = 'PO004'; end if;
  if pay_method = 'online' then
    if amount > (select m.available from private.tab_money(t.id) m) then raise exception 'reservado' using errcode = 'PO005'; end if;
    insert into public.payment_intents (establishment_id, tab_id, amount_cents, pdv_order_id)
      values (est, t.id, amount, o.id);
  elsif pay_method is not null then
    select * into v from private.tab_totals(t.id);
    due := least(amount, v.total - v.paid);
    -- A venda é recusada inteira: o app nunca registra menos do que o caixa informou (RF-06). O disponível já conta
    -- o pedido novo.
    if due > 0 and private.protection_level(est) = 'completa'
      and due > (select m.available from private.tab_money(t.id) m) then raise exception 'reservado' using errcode = 'PO005'; end if;
    if due > 0 then
      insert into public.payments (establishment_id, tab_id, method, card_kind, amount_cents, request_key, created_by)
      values (est, t.id, case when pay_method in ('credit', 'debit') then 'card' else pay_method end,
        case when pay_method in ('credit', 'debit') then pay_method end, due, key, private.uid());
    end if;
    done := private.close_if_paid(t.id);
  end if;
  return jsonb_build_object('number', o.number, 'cents', amount, 'closed', done);
exception
  when sqlstate 'PO001' then return jsonb_build_object('error', 'unavailable_item');
  when sqlstate 'PO003' then return jsonb_build_object('error', 'doneness');
  when sqlstate 'PO004' then return jsonb_build_object('error', 'price');
  when sqlstate 'PO005' then return jsonb_build_object('error', 'reserved');
  when invalid_text_representation or numeric_value_out_of_range then return jsonb_build_object('error', 'invalid');
end $function$;

create or replace function public.pdv_view(est uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'servicePercent', e.service_percent,
    'online', private.has_role(est, 'owner', 'manager', 'cashier')
      and exists (select 1 from public.payment_accounts a where a.establishment_id = est),
    'checkouts', (select coalesce(jsonb_agg(x.item order by x.created_at desc), '[]'::jsonb) from (
      select jsonb_build_object('key', o.idempotency_key, 'number', o.number, 'place', o.spot_name, 'cents', i.amount_cents) as item, o.created_at
      from public.orders o join public.payment_intents i on i.pdv_order_id = o.id
      join public.tabs t on t.id = o.tab_id and t.status = 'open'
      where o.establishment_id = est and o.created_by = private.uid() and o.status <> 'cancelled'
        and private.has_role(est, 'owner', 'manager', 'cashier')
        and not exists (select 1 from public.online_charges c where c.intent_id = i.id and c.status = 'paid')
      order by o.created_at desc limit 30) x),
    'level', private.protection_level(est),
    'menu', private.sale_menu(est),
    'spots', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', 'Mesa ' || p.label, 'sector', s.name,
        'status', case when t.id is not null then 'open' else coalesce(p.hold, 'free') end, 'waived', coalesce(t.service_waived, false),
        'refundDue', private.refund_balance(t.id))
          || private.online_notice(t.id, private.has_role(est, 'owner', 'manager'))
        order by s.created_at, length(p.label), p.label)
      from public.spots p join public.sectors s on s.id = p.sector_id
      left join public.tabs t on t.spot_id = p.id and t.status = 'open'
      where p.establishment_id = est and p.active), '[]'::jsonb))
  from public.establishments e where e.id = est and private.has_role(est, 'owner', 'manager', 'cashier', 'waiter')
$function$;

-- Sem meio de pagamento, consulta. Para cobrar, trava pedido e comanda antes de conferir o saldo.
create function public.pdv_checkout(est uuid, sale_key uuid, pay_kind text default null,
  amount integer default null, attempt_key uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders; t public.tabs; i public.payment_intents; c public.online_charges;
  account text; pub text; available integer; state_now text; opened boolean;
begin
  if not private.has_role(est, 'owner', 'manager', 'cashier') then return jsonb_build_object('error', 'session'); end if;
  select * into o from public.orders x where x.establishment_id = est and x.created_by = private.uid()
    and x.idempotency_key = sale_key;
  select * into i from public.payment_intents x where x.pdv_order_id = o.id and x.establishment_id = est and x.tab_id = o.tab_id;
  if not found then return jsonb_build_object('error', 'session'); end if;
  if pay_kind is not null then
    if pay_kind not in ('pix','card') or amount is distinct from i.amount_cents or attempt_key is null then
      return jsonb_build_object('error', 'invalid');
    end if;
    select a.mp_user_id, a.public_key into account, pub from public.payment_accounts a where a.establishment_id = est for share;
    if account is null or (pay_kind = 'card' and pub is null) then return jsonb_build_object('error', 'off'); end if;
    select * into o from public.orders x where x.id = i.pdv_order_id for update;
    select * into t from public.tabs x where x.id = i.tab_id for update;
    select * into c from public.online_charges x where x.intent_id = i.id and x.request_key = attempt_key;
    if found then
      if c.kind <> pay_kind then return jsonb_build_object('error', 'invalid'); end if;
      return jsonb_build_object('repeat', true, 'state', private.charge_state(c.id), 'id', c.id,
        'establishment', est, 'cents', c.amount_cents, 'ready', true);
    end if;
    perform 1 from public.cash_sessions x where x.establishment_id = est and x.closed_at is null for share;
    if not found then return jsonb_build_object('error', 'off'); end if;
  else
    select * into t from public.tabs x where x.id = i.tab_id;
    select a.mp_user_id, a.public_key into account, pub from public.payment_accounts a where a.establishment_id = est;
  end if;
  select * into c from public.online_charges x where x.intent_id = i.id
    order by (x.status = 'paid') desc, (x.status in ('pending','creating')) desc, x.created_at desc limit 1;
  select m.available into available from private.tab_money(t.id) m;
  opened := t.status = 'open' and o.status <> 'cancelled' and i.ended_at is null;
  if pay_kind is not null then
    if not opened or c.status = 'paid' then return jsonb_build_object('error','paid'); end if;
    if c.status in ('creating','pending') then return jsonb_build_object('error','waiting'); end if;
    if coalesce(available,0) < amount then return jsonb_build_object('error','changed'); end if;
    if (select count(*) from public.online_charges x where x.tab_id = i.tab_id and x.created_at > now() - interval '1 hour') >= 20
      then return jsonb_build_object('error','too_many'); end if;
    insert into public.online_charges (establishment_id, tab_id, amount_cents, kind, state, state_at, mp_user_id, intent_id, request_key, protection)
      values (est, i.tab_id, amount, pay_kind, 'creating', now(), account, i.id, attempt_key,
        nullif(private.protection_level(est),'desligada')) returning * into c;
    insert into public.charge_events (establishment_id, tab_id, charge_id, to_state, origin)
      values (est, i.tab_id, c.id, c.state, 'send');
    return jsonb_build_object('id', c.id, 'establishment', est, 'cents', amount, 'ready', false);
  end if;
  state_now := private.charge_state(c.id);
  return jsonb_build_object(
    'number', o.number, 'cents', i.amount_cents, 'place', o.spot_name,
    'subtotal', o.total_cents, 'note', o.note, 'created', o.created_at,
    'lines', (select jsonb_agg(jsonb_build_object('name', l.product_name, 'quantity', l.quantity,
      'details', concat_ws(', ', l.doneness, (select string_agg(opt->>'name', ', ') from jsonb_array_elements(l.options) opt)),
      'cents', l.unit_price_cents * l.quantity) order by l.id) from public.order_items l where l.order_id = o.id),
    'paid', case when o.status <> 'cancelled' and c.state = 'approved' and exists
      (select 1 from public.payments p where p.charge_id = c.id and p.voided_at is null) then c.kind end,
    'blocked', not opened or coalesce(c.status = 'paid', false) or account is null
      or not exists (select 1 from public.cash_sessions x where x.establishment_id = est and x.closed_at is null)
      or (coalesce(available,0) < i.amount_cents and coalesce(c.status,'ended') not in ('creating','pending')),
    'publicKey', pub, 'available', i.amount_cents, 'otherPayment', false,
    'attempt', case when c.status in ('creating','pending') then jsonb_build_object('kind', c.kind,
      'cents', c.amount_cents, 'state', state_now, 'manual', private.needs_decision(c.id)) end,
    'ended', case when state_now in ('cancelled','expired','refused') then
      jsonb_build_object('id', c.id, 'kind', c.kind, 'cents', c.amount_cents, 'state', state_now) end,
    'pixExpiresAt', floor(extract(epoch from c.expires_at)*1000),
    'charge', case when opened and state_now = 'waiting_pix' and c.expires_at > now() and c.mp_user_id = account
      then jsonb_build_object('kind','pix','code',c.qr_code,'cents',c.amount_cents) end);
end $$;
revoke execute on function public.pdv_checkout(uuid,uuid,text,integer,uuid) from public;
grant execute on function public.pdv_checkout(uuid,uuid,text,integer,uuid) to app_user;
