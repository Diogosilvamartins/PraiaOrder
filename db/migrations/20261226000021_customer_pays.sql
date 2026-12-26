-- O dono escolhe se o cliente paga pela própria tela. Desligado, o cliente só pede a conta.
-- Cartão: digitado na tela (o Mercado Pago guarda o número, aqui nunca passa) ou na maquininha, chamando o garçom.
-- A versão anterior do app continua funcionando depois desta migração.
alter table public.establishments add column customer_pays boolean not null default true;
-- Fora da lista do gerente em limit_manager_settings: só o dono muda.
grant update (customer_pays) on public.establishments to app_user;
alter table public.customer_sessions add column wants_card boolean not null default false;
-- Quanto a pessoa disse que vai pagar em dinheiro ou na maquininha, para o garçom saber.
alter table public.customer_sessions add column wants_cents integer check (wants_cents between 1 and 100000000);
-- Chave pública da conta conectada: é ela que o navegador do cliente usa para cifrar o cartão.
alter table public.payment_accounts add column public_key text check (char_length(public_key) <= 200);

drop function public.save_payment_account(uuid, text, text, text, timestamptz);
CREATE OR REPLACE FUNCTION public.save_payment_account(est uuid, mp_user text, access text, refresh text, expires timestamp with time zone, pub text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not private.has_role(est, 'owner') then return 'forbidden'; end if;
  insert into public.payment_accounts (establishment_id, mp_user_id, access_token, refresh_token, expires_at, connected_by, public_key)
  values (est, mp_user, access, refresh, expires, private.uid(), pub)
  on conflict (establishment_id) do update set mp_user_id = excluded.mp_user_id, access_token = excluded.access_token,
    refresh_token = excluded.refresh_token, expires_at = excluded.expires_at, connected_at = now(),
    connected_by = excluded.connected_by, refresh_claimed_at = null, public_key = excluded.public_key;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (est, private.uid(), 'payment_account.connected', jsonb_build_object('mp_user_id', mp_user));
  return 'ok';
end $function$;
revoke execute on function public.save_payment_account(uuid, text, text, text, timestamptz, text) from public;
grant execute on function public.save_payment_account(uuid, text, text, text, timestamptz, text) to app_user;

drop function private.request_bill(text, integer);
CREATE OR REPLACE FUNCTION private.request_bill(hash text, cash_for integer DEFAULT NULL::integer, card boolean DEFAULT false, value integer DEFAULT NULL::integer)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v record;
begin
  select * into v from private.session_of(hash);
  if not found then return 'session'; end if;
  if cash_for is not null and cash_for not between 0 and 100000000 then return 'bad'; end if;
  if value is not null and value not between 1 and 100000000 then return 'bad'; end if;
  if (cash_for is not null or card) and not (select e.customer_pays from public.establishments e where e.id = v.establishment_id) then return 'off'; end if;
  update public.customer_sessions set cash_for_cents = cash_for, wants_card = coalesce(card, false) and cash_for is null, wants_cents = value
    where id = v.session_id and (cash_for is not null or card);
  update public.tabs set bill_requested_at = coalesce(bill_requested_at, now()) where spot_id = v.spot_id and status = 'open';
  return 'ok';
end $function$;
revoke execute on function private.request_bill(text, integer, boolean, integer) from public;
grant execute on function private.request_bill(text, integer, boolean, integer) to app_server;

CREATE OR REPLACE FUNCTION public.add_payment(target uuid, pay_method text, cents integer, key uuid, payer uuid DEFAULT NULL::uuid, received integer DEFAULT NULL::integer)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare t public.tabs := private.lock_tab(target); v record;
begin
  if t.id is null then return 'forbidden'; end if;
  if exists (select 1 from public.payments p where p.tab_id = target and p.request_key = key) then return 'ok'; end if;
  if t.status <> 'open' then return 'stale'; end if;
  select * into v from private.tab_totals(target);
  if cents is null or cents <= 0 or cents > v.total - v.paid or pay_method not in ('cash', 'card', 'pix') then return 'bad'; end if;
  if received is not null and (pay_method <> 'cash' or received < cents or received > 100000000) then return 'bad'; end if;
  if payer is not null and payer not in (select p.session_id from private.tab_people(target) p) then return 'bad'; end if;
  insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by, payer_id, received_cents)
  values (t.establishment_id, target, pay_method, cents, key, private.uid(), payer, received);
  update public.customer_sessions set cash_for_cents = null, wants_card = false, wants_cents = null where id = payer;
  return case when private.close_if_paid(target) then 'closed' else 'ok' end;
end $function$;

drop function private.start_charge(text, integer, text, uuid);
CREATE OR REPLACE FUNCTION private.start_charge(hash text, parts integer, pay_kind text, target uuid DEFAULT NULL::uuid, amount integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s record; t public.tabs; v record; others integer; cents integer; c public.online_charges;
begin
  if pay_kind not in ('pix', 'card') or pay_kind is null then raise exception 'meio de pagamento inválido'; end if;
  if target is null then
    select x.session_id, x.establishment_id, x.spot_id, null::uuid as tab_id into s from private.session_of(hash) x;
  else
    select g.id as session_id, g.establishment_id, null::uuid as spot_id, o.tab_id into s from public.customer_sessions g
      join public.establishments e on e.id = g.establishment_id and e.status = 'active'
      join public.orders o on o.session_id = g.id and o.id = target join public.deliveries d on d.order_id = o.id
      where g.token_hash = hash and g.spot_id is null and g.expires_at > now();
  end if;
  if not found then return jsonb_build_object('error', 'session'); end if;
  -- Só a mesa: no delivery não há garçom para receber.
  if target is null and not (select e.customer_pays from public.establishments e where e.id = s.establishment_id) then
    return jsonb_build_object('error', 'off');
  end if;
  if not exists (select 1 from public.payment_accounts where establishment_id = s.establishment_id) then
    return jsonb_build_object('error', 'off');
  end if;
  select * into t from public.tabs where (spot_id = s.spot_id or id = s.tab_id) and status = 'open' for update;
  if not found then return jsonb_build_object('error', 'paid'); end if;
  if pay_kind = 'card' and exists (select 1 from public.online_charges x where x.tab_id = t.id and x.session_id = s.session_id
      and x.kind = 'card' and x.status = 'creating' and x.created_at > now() - interval '10 minutes') then
    return jsonb_build_object('error', 'waiting');
  end if;
  select * into v from private.tab_totals(t.id);
  if v.total <= v.paid then return jsonb_build_object('error', 'paid'); end if;
  -- O que outra pessoa do mesmo local está pagando agora não é cobrado de novo.
  select coalesce(sum(x.amount_cents), 0) into others from public.online_charges x
    where x.tab_id = t.id and x.status in ('creating', 'pending') and x.session_id is distinct from s.session_id
      and x.created_at > now() - interval '10 minutes';
  -- `amount` é o valor que a pessoa digitou; nunca passa do que falta.
  cents := least(case when amount is not null then amount when parts = 0 then coalesce((select p.due from private.tab_people(t.id) p where p.session_id = s.session_id), 0)
    else ceil((v.total - v.paid)::numeric / greatest(1, least(coalesce(parts, 1), 10)))::integer end, v.total - v.paid - others);
  if cents <= 0 then return jsonb_build_object('error', 'waiting'); end if;
  select * into c from public.online_charges x where x.tab_id = t.id and x.session_id = s.session_id
    and x.kind = pay_kind and x.status = 'pending' and x.amount_cents = cents and x.expires_at > now() + interval '2 minutes' limit 1;
  if found then return jsonb_build_object('id', c.id, 'establishment', t.establishment_id, 'cents', cents, 'ready', true, 'url', c.checkout_url); end if;
  if (select count(*) from public.online_charges x where x.tab_id = t.id and x.created_at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('error', 'too_many');
  end if;
  insert into public.online_charges (establishment_id, tab_id, session_id, amount_cents, kind)
  values (t.establishment_id, t.id, s.session_id, cents, pay_kind) returning * into c;
  return jsonb_build_object('id', c.id, 'establishment', c.establishment_id, 'cents', cents, 'ready', false);
end $function$;
revoke execute on function private.start_charge(text, integer, text, uuid, integer) from public;
grant execute on function private.start_charge(text, integer, text, uuid, integer) to app_server;

CREATE OR REPLACE FUNCTION private.customer_tab(hash text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  from private.session_of(hash) s
  join public.tabs t on t.spot_id = s.spot_id and t.status = 'open'
  cross join lateral private.tab_totals(t.id) v
$function$;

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
      'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.product_name, 'quantity', i.quantity,
            'cents', i.unit_price_cents * i.quantity,
            'shares', (select coalesce(jsonb_agg(jsonb_build_object('id', s.session_id, 'cents', s.cents, 'fixed', s.fixed) order by s.session_id), '[]'::jsonb)
              from private.tab_shares(t.id) s where s.item_id = i.id)) order by o.number, i.product_name, i.id)
          from public.orders o join public.order_items i on i.order_id = o.id
          where o.tab_id = t.id and o.status <> 'cancelled'), '[]'::jsonb)
        || coalesce((select jsonb_agg(jsonb_build_object('name', 'Taxa de entrega', 'quantity', 1, 'cents', d.fee_cents))
          from public.orders o join public.deliveries d on d.order_id = o.id where o.tab_id = t.id and o.status <> 'cancelled' and d.fee_cents > 0), '[]'::jsonb),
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
  where t.establishment_id = est and private.has_role(est, 'owner', 'manager', 'cashier', 'waiter')
    and (t.status = 'open' or t.closed_at > now() - interval '12 hours')
$function$;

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
        where money and t.establishment_id = est and t.status = 'open'), '')),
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
      ) a), '[]'::jsonb));
end $function$;

CREATE OR REPLACE FUNCTION private.delivery_track(code text, hash text, target uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    from public.orders o join public.deliveries d on d.order_id = o.id join public.establishments e on e.id = o.establishment_id
    cross join lateral private.tab_totals(o.tab_id) v
    where o.id = target and o.session_id = s.session_id);
end $function$;

-- Só o dono pergunta, e só se a conta conectada já permite digitar o cartão. A chave em si não sai.
create function public.can_type_card(est uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.payment_accounts a where a.establishment_id = est and a.public_key is not null)
    and private.has_role(est, 'owner')
$$;
revoke execute on function public.can_type_card(uuid) from public;
grant execute on function public.can_type_card(uuid) to app_user;
