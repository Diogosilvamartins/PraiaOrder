-- Telas do cliente e aviso à equipe (UI-01 a UI-03, UI-06 a UI-08 e UI-10 da SPEC pagamentos-duplicados-mercado-pago).
-- Só leituras: nenhuma gravação muda, e o app anterior segue funcionando.

-- Igual à anterior, mais `ended`: como terminou a última tentativa, para a tela dizer o motivo.
create or replace function private.payment_view(target uuid, person uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v record; est uuid; held integer := 0; attempt jsonb; others boolean := false; last public.online_charges; ended jsonb;
begin
  select establishment_id into est from public.tabs where id = target;
  if not found then return jsonb_build_object('attempt', null, 'available', 0, 'otherPayment', false, 'ended', null); end if;
  select * into v from private.tab_totals(target);
  if private.protected(est) then
    select coalesce(sum(c.amount_cents), 0), coalesce(bool_or(c.id not in (select o.id from private.own_charges(target, person) o)), false)
      into held, others from public.online_charges c where c.tab_id = target and c.status in ('creating', 'pending');
    -- A que trava primeiro: o Pix aguardando ainda pode ser pago pela própria pessoa.
    select jsonb_build_object('kind', c.kind, 'cents', c.amount_cents, 'state', private.charge_state(c.id),
        'manual', private.needs_decision(c.id))
      into attempt from private.own_charges(target, person) c order by c.state = 'waiting_pix', c.created_at desc limit 1;
  end if;
  -- Como terminou a última tentativa da própria sessão, se nada veio depois dela (UI-06).
  if attempt is null then
    select c.* into last from public.online_charges c
      where c.tab_id = target and (c.session_id = person
        or c.intent_id in (select l.intent_id from public.payment_intent_sessions l where l.session_id = person))
      order by c.created_at desc, c.id limit 1;
    if last.status = 'ended' and last.state in ('refused', 'cancelled', 'expired') then
      ended := jsonb_build_object('id', last.id, 'kind', last.kind, 'cents', last.amount_cents, 'state', last.state);
    end if;
  end if;
  return jsonb_build_object('attempt', attempt, 'available', greatest(0, v.total - v.paid - held), 'otherPayment', others, 'ended', ended);
end $$;

-- A migração anterior redefiniu estas 2 leituras sem `selfPay`, `publicKey` e `wantsCard`, e o cliente ficava
-- sem como pagar pelo celular. Os campos voltam.
create or replace function private.customer_tab(hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('billRequested', t.bill_requested_at is not null,
    'subtotal', v.subtotal, 'service', v.service, 'total', v.total, 'paid', v.paid,
    'pix', exists (select 1 from public.payment_accounts a where a.establishment_id = t.establishment_id),
    'selfPay', (select e.customer_pays from public.establishments e where e.id = t.establishment_id),
    'publicKey', (select a.public_key from public.payment_accounts a where a.establishment_id = t.establishment_id),
    'wantsCard', (select c.wants_card from public.customer_sessions c where c.id = s.session_id),
    'people', (select count(*) from private.tab_people(t.id) p where p.cents > 0),
    'cashFor', (select c.cash_for_cents from public.customer_sessions c where c.id = s.session_id),
    'mine', (select jsonb_build_object('subtotal', p.cents, 'service', p.service, 'paid', p.paid, 'due', p.due) from private.tab_people(t.id) p where p.session_id = s.session_id),
    'items', coalesce((select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity, 'cents', x.cents, 'whole', i.unit_price_cents * i.quantity)
        order by o.number, i.product_name, i.id)
      from private.tab_shares(t.id) x join public.order_items i on i.id = x.item_id join public.orders o on o.id = i.order_id where x.session_id = s.session_id), '[]'::jsonb),
    'charge', (select jsonb_build_object('kind', c.kind, 'code', c.qr_code, 'url', c.checkout_url, 'cents', c.amount_cents) from public.online_charges c
      where c.tab_id = t.id and c.session_id = s.session_id and c.status = 'pending' and c.expires_at > now()
      order by c.created_at desc limit 1))
    || private.payment_view(t.id, s.session_id)
  from private.session_of(hash) s
  join public.tabs t on t.spot_id = s.spot_id and t.status = 'open'
  cross join lateral private.tab_totals(t.id) v
$$;

create or replace function private.delivery_track(code text, hash text, target uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s record;
begin
  select * into s from private.delivery_session(code, hash);
  if not found then return null; end if;
  perform private.approve_due(s.establishment_id);
  return (select jsonb_build_object('id', o.id, 'number', o.number, 'status', o.status, 'delivery', d.status, 'note', o.note,
      'cancel', (select r.status from public.cancel_requests r where r.order_id = o.id),
      'customer', (select c.customer_name from public.customer_sessions c where c.id = s.session_id),
      'time', to_char(o.created_at at time zone 'America/Bahia', 'DD/MM HH24:MI'),
      'address', d.address, 'reference', d.reference,
      'to', case when d.lat is not null then jsonb_build_object('lat', d.lat, 'lng', d.lng) end,
      'from', case when e.lat is not null then jsonb_build_object('lat', e.lat, 'lng', e.lng) end,
      'courier', case when d.courier_seen_at is not null then jsonb_build_object('lat', d.courier_lat, 'lng', d.courier_lng,
        'seconds', extract(epoch from now() - d.courier_seen_at)::integer) end,
      'leftAt', to_char(d.left_at at time zone 'America/Bahia', 'HH24:MI'), 'doneAt', to_char(d.done_at at time zone 'America/Bahia', 'HH24:MI'),
      'items', (select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity, 'doneness', i.doneness, 'cents', i.unit_price_cents * i.quantity,
          'options', (select coalesce(jsonb_agg(x->>'name'), '[]'::jsonb) from jsonb_array_elements(i.options) x)) order by i.product_name, i.id)
        from public.order_items i where i.order_id = o.id),
      'feeCents', d.fee_cents, 'totalCents', o.total_cents, 'pay', d.pay, 'changeFor', d.change_for_cents,
      'due', greatest(0, v.total - v.paid), 'paid', v.paid,
      'online', exists (select 1 from public.payment_accounts a where a.establishment_id = e.id),
      'publicKey', (select a.public_key from public.payment_accounts a where a.establishment_id = e.id),
      'charge', (select jsonb_build_object('kind', c.kind, 'code', c.qr_code, 'url', c.checkout_url, 'cents', c.amount_cents) from public.online_charges c
        where c.tab_id = o.tab_id and c.session_id = s.session_id and c.status = 'pending' and c.expires_at > now() order by c.created_at desc limit 1),
      'about', private.about(e.id))
      || private.payment_view(o.tab_id, s.session_id)
    from public.orders o join public.deliveries d on d.order_id = o.id join public.establishments e on e.id = o.establishment_id
    cross join lateral private.tab_totals(o.tab_id) v
    where o.id = target and o.session_id = s.session_id);
end $$;

-- O aviso de uma comanda para a equipe: quanto está reservado por cobrança sem resultado e quanto sobra. Só dono e
-- gerente recebem o id e o valor do Pix que dá para cancelar; o código Pix não sai. Sem comanda, tudo zerado.
create function private.online_notice(target uuid, managers boolean) returns jsonb
language sql stable security definer set search_path = '' as $$
  with cancellable as (
    -- As mesmas condições de `begin_pix_cancel`.
    select c.id, c.amount_cents, c.created_at from public.online_charges c
    where c.tab_id = target and c.kind = 'pix' and c.status = 'pending' and c.mp_order_id is not null and c.review_reason is null)
  select jsonb_build_object(
    'reserved', coalesce((select m.reserved from private.tab_money(target) m), 0),
    'available', coalesce((select m.available from private.tab_money(target) m), 0),
    'pixOpen', exists (select 1 from cancellable),
    'pix', case when managers then coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'cents', x.amount_cents) order by x.created_at, x.id)
      from cancellable x), '[]'::jsonb) end)
$$;
revoke execute on function private.online_notice(uuid, boolean) from public;

-- As 3 leituras da equipe são iguais às anteriores, mais `reserved`, `available`, `pixOpen` e `pix`.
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
      || private.online_notice(t.id, private.has_role(est, 'owner', 'manager'))
    order by t.status desc, t.bill_requested_at nulls last, t.opened_at), '[]'::jsonb)
  from public.tabs t cross join lateral private.tab_totals(t.id) v
  left join public.tab_debts d on d.tab_id = t.id
  where t.establishment_id = est and private.has_role(est, 'owner', 'manager', 'cashier', 'waiter')
    and (t.status = 'open' or t.closed_at > now() - interval '12 hours' or (d.id is not null and v.total > v.paid))
$function$;

CREATE OR REPLACE FUNCTION public.pdv_view(est uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'servicePercent', e.service_percent,
    'menu', private.sale_menu(est),
    'spots', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', 'Mesa ' || p.label, 'sector', s.name,
        'status', case when t.id is not null then 'open' else coalesce(p.hold, 'free') end, 'waived', coalesce(t.service_waived, false))
          || private.online_notice(t.id, private.has_role(est, 'owner', 'manager'))
        order by s.created_at, length(p.label), p.label)
      from public.spots p join public.sectors s on s.id = p.sector_id
      left join public.tabs t on t.spot_id = p.id and t.status = 'open'
      where p.establishment_id = est and p.active), '[]'::jsonb))
  from public.establishments e where e.id = est and private.has_role(est, 'owner', 'manager', 'cashier', 'waiter')
$function$;

CREATE OR REPLACE FUNCTION public.delivery_board(est uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with me as (select private.role_in(est) as role, private.uid() as id),
  rows as (
    select o.id, o.number, o.status as order_status, o.note, o.total_cents, o.created_at, o.session_id, o.tab_id, d.status, d.address, d.reference,
      d.lat, d.lng, d.fee_cents, d.pay, d.change_for_cents, d.courier_id, d.left_at, d.done_at, d.courier_lat, d.courier_lng, d.courier_accuracy_m, d.courier_seen_at,
      me.role = 'courier' as mine_only, d.courier_id = me.id as mine
    from me join public.deliveries d on d.establishment_id = est join public.orders o on o.id = d.order_id
    where me.role in ('owner', 'manager', 'cashier', 'waiter', 'courier') and d.created_at > now() - interval '1 day')
  select case when (select role from me) in ('owner', 'manager', 'cashier', 'waiter', 'courier') then jsonb_build_object(
    'point', (select case when e.lat is not null then jsonb_build_object('lat', e.lat, 'lng', e.lng) end from public.establishments e where e.id = est),
    'couriers', case when (select role from me) <> 'courier' then coalesce((select jsonb_agg(jsonb_build_object('id', m.user_id, 'name', f.username) order by f.username)
      from public.memberships m join public.profiles f on f.user_id = m.user_id where m.establishment_id = est and m.role = 'courier'), '[]'::jsonb) else '[]'::jsonb end,
    'preparing', (select count(*) from rows r where not r.mine_only and r.status = 'waiting' and r.order_status <> 'ready'),
    'deliveries', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'number', r.number, 'status', r.status, 'note', r.note,
        'time', to_char(r.created_at at time zone 'America/Bahia', 'HH24:MI'), 'leftAt', to_char(r.left_at at time zone 'America/Bahia', 'HH24:MI'),
        'doneAt', to_char(r.done_at at time zone 'America/Bahia', 'HH24:MI'),
        'customer', c.customer_name, 'whatsapp', case when not r.mine_only or (r.mine and r.status = 'out') then c.customer_whatsapp end,
        'address', r.address, 'reference', r.reference, 'to', case when r.lat is not null then jsonb_build_object('lat', r.lat, 'lng', r.lng) end,
        'totalCents', r.total_cents, 'due', greatest(0, v.total - v.paid), 'pay', r.pay, 'changeFor', r.change_for_cents,
        'mine', coalesce(r.mine, false), 'courier', (select f.username from public.profiles f where f.user_id = r.courier_id),
        'position', case when r.courier_seen_at is not null then jsonb_build_object('lat', r.courier_lat, 'lng', r.courier_lng,
          'seconds', extract(epoch from now() - r.courier_seen_at)::integer) end,
        'items', (select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity, 'doneness', i.doneness,
            'options', (select coalesce(jsonb_agg(x->>'name'), '[]'::jsonb) from jsonb_array_elements(i.options) x)) order by i.product_name, i.id)
          from public.order_items i where i.order_id = r.id))
          || private.online_notice(r.tab_id, (select role from me) in ('owner', 'manager')) order by r.created_at)
      from rows r left join public.customer_sessions c on c.id = r.session_id cross join lateral private.tab_totals(r.tab_id) v
      where (r.status = 'waiting' and r.order_status = 'ready') or (r.status in ('out', 'done') and (not r.mine_only or r.mine))), '[]'::jsonb)) end
$function$;

-- Igual à anterior, com as cobranças sem resultado na revisão.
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
      || coalesce((select string_agg(c.id::text, ',' order by c.id) from public.online_charges c
        where mine in ('owner', 'manager') and c.establishment_id = est and c.status in ('creating', 'pending')
          and private.needs_decision(c.id)), '')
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
            and private.needs_decision(c.id)
      ) a), '[]'::jsonb));
end $function$;
