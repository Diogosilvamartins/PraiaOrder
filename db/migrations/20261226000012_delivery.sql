-- Delivery: pedido por link, entregador com GPS e acompanhamento ao vivo pelo cliente e pela equipe.
-- A posição do entregador só existe durante a entrega: some quando ela termina, volta ou é cancelada.

-- Começa desligado: nada muda até o dono ligar.
alter table public.establishments
  add column delivery_enabled boolean not null default false,
  add column delivery_fee_cents integer not null default 0 check (delivery_fee_cents between 0 and 100000),
  -- Nulo: entrega em qualquer distância.
  add column delivery_radius_m integer check (delivery_radius_m between 100 and 100000),
  add column lat double precision check (lat between -90 and 90),
  add column lng double precision check (lng between -180 and 180),
  add constraint establishments_point check ((lat is null) = (lng is null));
grant update (delivery_enabled, delivery_fee_cents, delivery_radius_m, lat, lng) on public.establishments to app_user;

-- Quem pede de longe não tem mesa. `session_of` continua exigindo uma, então nada da tela da mesa vale para essas sessões.
alter table public.customer_sessions alter column spot_id drop not null;

create table public.deliveries (
  order_id uuid primary key,
  establishment_id uuid not null,
  status text not null default 'waiting' check (status in ('waiting', 'out', 'done', 'cancelled')),
  address text not null default '' check (char_length(address) <= 300),
  reference text not null default '' check (char_length(reference) <= 200),
  lat double precision check (lat between -90 and 90),
  lng double precision check (lng between -180 and 180),
  fee_cents integer not null check (fee_cents >= 0),
  -- Como a pessoa vai pagar: agora pelo celular, ou na porta em dinheiro ou cartão.
  pay text not null check (pay in ('online', 'cash', 'card')),
  change_for_cents integer check (change_for_cents > 0),
  courier_id uuid,
  left_at timestamptz,
  done_at timestamptz,
  courier_lat double precision check (courier_lat between -90 and 90),
  courier_lng double precision check (courier_lng between -180 and 180),
  courier_accuracy_m integer,
  courier_seen_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (order_id, establishment_id) references public.orders (id, establishment_id) on delete cascade,
  check ((lat is null) = (lng is null)),
  check (status <> 'out' or courier_id is not null),
  check (status = 'out' or courier_seen_at is null)
);
create index deliveries_open on public.deliveries (establishment_id, status) where status in ('waiting', 'out');
create index deliveries_recent on public.deliveries (establishment_id, created_at desc);

-- Endereço e posição só saem por função, que confere quem está pedindo.
alter table public.deliveries enable row level security;
alter table public.deliveries force row level security;
revoke all on public.deliveries from public;
do $$ begin
  execute format('create policy owner_functions on public.deliveries to %I using (true) with check (true)', current_user);
end $$;

-- O entregador só vê as próprias entregas, e não os pedidos da casa.
alter policy orders_select on public.orders using (private.role_in(establishment_id) <> 'courier');
alter policy order_items_select on public.order_items using (private.role_in(establishment_id) <> 'courier');
alter policy waiter_calls_select on public.waiter_calls using (private.role_in(establishment_id) <> 'courier');

-- Distância em metros pela superfície da Terra.
create function private.meters(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision) returns integer
language sql immutable set search_path = '' as $$
  select (12742000 * asin(least(1, sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)))))::integer
$$;

-- Pedido encerrado apaga as posições. Cancelado, fecha também a conta dele: não há mais nada a cobrar.
create function private.delivery_ended() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.deliveries set status = case when new.status = 'cancelled' then 'cancelled' else 'done' end, done_at = now(),
    lat = null, lng = null, courier_lat = null, courier_lng = null, courier_accuracy_m = null, courier_seen_at = null
  where order_id = new.id;
  if found and new.status = 'cancelled' then
    perform 1 from public.tabs where id = new.tab_id for update;
    perform private.close_if_paid(new.tab_id);
  end if;
  return null;
end $$;
create trigger delivery_ended after update of status on public.orders for each row
  when (new.status in ('delivered', 'cancelled') and old.status is distinct from new.status) execute function private.delivery_ended();

-- A sessão de quem pediu de longe neste estabelecimento. O código é o mesmo endereço público da lista de espera.
create function private.delivery_session(code text, hash text) returns table (session_id uuid, establishment_id uuid)
language sql stable security definer set search_path = '' as $$
  select c.id, e.id from public.customer_sessions c join public.establishments e on e.id = c.establishment_id
  where e.queue_code = code and e.status = 'active' and c.token_hash = hash and c.spot_id is null and c.expires_at > now()
$$;

create function private.delivery_menu(code text, hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('about', private.about(e.id), 'enabled', e.delivery_enabled, 'open', private.is_open(e.id), 'opens', private.next_opening(e.id),
    'feeCents', e.delivery_fee_cents, 'radius', e.delivery_radius_m,
    'point', case when e.lat is not null then jsonb_build_object('lat', e.lat, 'lng', e.lng) end,
    'online', exists (select 1 from public.payment_accounts a where a.establishment_id = e.id),
    'menu', case when e.delivery_enabled then private.sale_menu(e.id) else '[]'::jsonb end,
    'orders', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'number', o.number, 'status', o.status, 'delivery', d.status) order by o.created_at desc)
      from private.delivery_session(code, hash) s join public.orders o on o.session_id = s.session_id join public.deliveries d on d.order_id = o.id), '[]'::jsonb))
  from public.establishments e where e.queue_code = code and e.status = 'active'
$$;

-- `dest`: {name, whatsapp, address, reference, lat, lng, pay, changeFor}, já conferido no aplicativo. Preço e taxa saem do banco.
-- Respostas: {id, number} ou {error: 'off' | 'closed' | 'far' | 'online_off' | 'change' | 'too_many' | 'busy' | 'invalid' | 'unavailable_item' | 'doneness'}.
create function private.place_delivery(code text, hash text, key uuid, dest jsonb, items jsonb, order_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  e public.establishments; o public.orders; session uuid; tab uuid; new_number integer; total integer;
  to_lat double precision := (dest->>'lat')::double precision; to_lng double precision := (dest->>'lng')::double precision;
  change integer := (dest->>'changeFor')::integer;
begin
  select * into e from public.establishments x where x.queue_code = code and x.status = 'active';
  if not found or not e.delivery_enabled then return jsonb_build_object('error', 'off'); end if;
  if key is null or hash is null then return jsonb_build_object('error', 'invalid'); end if;
  perform pg_advisory_xact_lock(hashtextextended(key::text, 4));
  -- Repetição de um envio que ficou sem resposta. No primeiro pedido o aparelho pode nem ter recebido o cookie: a chave,
  -- que só ele conhece, devolve a sessão.
  select x.* into o from public.orders x join public.deliveries d on d.order_id = x.id where x.establishment_id = e.id and x.idempotency_key = key;
  if found then
    update public.customer_sessions c set token_hash = hash
      where c.id = o.session_id and c.token_hash <> hash and not exists (select 1 from public.customer_sessions y where y.token_hash = hash);
    return jsonb_build_object('id', o.id, 'number', o.number);
  end if;
  if not private.is_open(e.id) then return jsonb_build_object('error', 'closed'); end if;
  if coalesce(dest->>'address', '') = '' and to_lat is null then return jsonb_build_object('error', 'invalid'); end if;
  if e.delivery_radius_m is not null and e.lat is not null and to_lat is not null
    and private.meters(e.lat, e.lng, to_lat, to_lng) > e.delivery_radius_m then return jsonb_build_object('error', 'far'); end if;
  if dest->>'pay' = 'online' and not exists (select 1 from public.payment_accounts a where a.establishment_id = e.id) then
    return jsonb_build_object('error', 'online_off');
  end if;
  if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 30 then
    return jsonb_build_object('error', 'invalid');
  end if;
  -- Freio: o endereço é público e ninguém fez login.
  perform pg_advisory_xact_lock(hashtextextended(e.id::text, 5));
  if (select count(*) from public.deliveries d where d.establishment_id = e.id and d.created_at > now() - interval '10 minutes') >= 40 then
    return jsonb_build_object('error', 'busy');
  end if;
  if (select count(*) from public.deliveries d join public.orders x on x.id = d.order_id join public.customer_sessions c on c.id = x.session_id
      where d.establishment_id = e.id and d.created_at > now() - interval '10 minutes'
        and (c.token_hash = hash or c.customer_whatsapp = dest->>'whatsapp')) >= 3 then
    return jsonb_build_object('error', 'too_many');
  end if;

  insert into public.customer_sessions as c (establishment_id, token_hash, customer_name, customer_whatsapp, expires_at)
  values (e.id, hash, dest->>'name', dest->>'whatsapp', now() + interval '1 day')
  on conflict (token_hash) do update set customer_name = excluded.customer_name, customer_whatsapp = excluded.customer_whatsapp, expires_at = excluded.expires_at
    where c.establishment_id = excluded.establishment_id and c.spot_id is null
  returning c.id into session;
  if session is null then return jsonb_build_object('error', 'invalid'); end if;

  new_number := private.next_order_number(e.id);
  insert into public.tabs (establishment_id, spot_name, service_waived) values (e.id, 'Delivery ' || new_number, true) returning id into tab;
  insert into public.orders (establishment_id, session_id, idempotency_key, number, spot_name, total_cents, note, tab_id)
  values (e.id, session, key, new_number, 'Delivery', 0, left(btrim(coalesce(order_note, '')), 200), tab) returning * into o;
  total := private.fill_order(o.id, e.id, items) + e.delivery_fee_cents;
  if change < total then raise exception 'troco' using errcode = 'PO005'; end if;
  update public.orders set total_cents = total where id = o.id;
  insert into public.deliveries (order_id, establishment_id, address, reference, lat, lng, fee_cents, pay, change_for_cents)
  values (o.id, e.id, coalesce(dest->>'address', ''), coalesce(dest->>'reference', ''), to_lat, to_lng, e.delivery_fee_cents, dest->>'pay',
    case when dest->>'pay' = 'cash' then change end);
  return jsonb_build_object('id', o.id, 'number', new_number);
exception
  when sqlstate 'PO001' then return jsonb_build_object('error', 'unavailable_item');
  when sqlstate 'PO003' then return jsonb_build_object('error', 'doneness');
  when sqlstate 'PO005' then return jsonb_build_object('error', 'change');
  when invalid_text_representation or numeric_value_out_of_range or check_violation or not_null_violation then return jsonb_build_object('error', 'invalid');
end $$;

-- O que o cliente acompanha. A posição do entregador só sai a caminho, e o nome de usuário dele nunca sai.
create function private.delivery_track(code text, hash text, target uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s record;
begin
  select * into s from private.delivery_session(code, hash);
  if not found then return null; end if;
  perform private.approve_due(s.establishment_id);
  return (select jsonb_build_object('id', o.id, 'number', o.number, 'status', o.status, 'delivery', d.status, 'note', o.note,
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
      'charge', (select jsonb_build_object('kind', c.kind, 'code', c.qr_code, 'url', c.checkout_url, 'cents', c.amount_cents) from public.online_charges c
        where c.tab_id = o.tab_id and c.session_id = s.session_id and c.status = 'pending' and c.expires_at > now() order by c.created_at desc limit 1),
      'about', private.about(e.id))
    from public.orders o join public.deliveries d on d.order_id = o.id join public.establishments e on e.id = o.establishment_id
    cross join lateral private.tab_totals(o.tab_id) v
    where o.id = target and o.session_id = s.session_id);
end $$;

-- Tela de Entregas. O entregador recebe só o que está pronto para levar e o que é dele; o telefone, só depois de pegar.
create function public.delivery_board(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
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
          from public.order_items i where i.order_id = r.id)) order by r.created_at)
      from rows r left join public.customer_sessions c on c.id = r.session_id cross join lateral private.tab_totals(r.tab_id) v
      where (r.status = 'waiting' and r.order_status = 'ready') or (r.status in ('out', 'done') and (not r.mine_only or r.mine))), '[]'::jsonb)) end
$$;

-- 'take' sai para entregar (sem `courier`, quem tocou leva), 'back' devolve ao balcão e 'done' entrega e registra o que recebeu.
-- Respostas: 'ok', 'stale', 'forbidden', 'bad' ou 'unpaid' (falta dizer como foi pago).
create function public.delivery_step(target uuid, step text, courier uuid default null, pay_method text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare o public.orders := private.lock_order(target); d public.deliveries; me uuid := private.uid(); staff boolean; v record;
begin
  if o.id is null then return 'forbidden'; end if;
  staff := private.has_role(o.establishment_id, 'owner', 'manager', 'cashier', 'waiter');
  if not staff and not private.has_role(o.establishment_id, 'courier') then return 'forbidden'; end if;
  select * into d from public.deliveries where order_id = target for update;
  if not found then return 'forbidden'; end if;

  if step = 'take' then
    courier := coalesce(courier, me);
    if courier <> me and not (staff and exists (select 1 from public.memberships m
      where m.establishment_id = o.establishment_id and m.user_id = courier and m.role = 'courier')) then return 'forbidden'; end if;
    if d.status <> 'waiting' or o.status <> 'ready' then return 'stale'; end if;
    update public.deliveries set status = 'out', courier_id = courier, left_at = now() where order_id = target;
    return 'ok';
  end if;

  if step not in ('back', 'done') or step is null then return 'bad'; end if;
  if not staff and d.courier_id is distinct from me then return 'forbidden'; end if;
  if d.status <> 'out' then return 'stale'; end if;
  if step = 'back' then
    update public.deliveries set status = 'waiting', courier_id = null, left_at = null,
      courier_lat = null, courier_lng = null, courier_accuracy_m = null, courier_seen_at = null where order_id = target;
    return 'ok';
  end if;

  perform 1 from public.tabs where id = o.tab_id for update;
  select * into v from private.tab_totals(o.tab_id);
  if v.total > v.paid then
    if pay_method is null or pay_method not in ('cash', 'card', 'pix') then return 'unpaid'; end if;
    insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by)
    values (o.establishment_id, o.tab_id, pay_method, v.total - v.paid, target, me);
    perform private.close_if_paid(o.tab_id);
  end if;
  update public.order_items set progress = 'delivered', delivered_at = now(), delivered_by = d.courier_id where order_id = target;
  perform private.sync_order(target);
  return 'ok';
end $$;

-- Posição de quem está a caminho, em todas as entregas que está levando. Sem entrega na rua, nada é guardado.
create function public.courier_position(est uuid, at_lat double precision, at_lng double precision, accuracy integer) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if private.role_in(est) is null then return 'forbidden'; end if;
  update public.deliveries set courier_lat = at_lat, courier_lng = at_lng, courier_accuracy_m = accuracy, courier_seen_at = now()
  where establishment_id = est and courier_id = private.uid() and status = 'out';
  return case when found then 'ok' else 'idle' end;
end $$;

-- Pedido para pagar pelo celular não é aprovado sozinho antes de o dinheiro cair; a equipe pode aprovar à mão.
create or replace function private.approve_due(est uuid) returns void
language sql security definer set search_path = '' as $$
  with due as (
    update public.orders o set status = 'preparing', approved_at = o.waiting_since + make_interval(mins => e.auto_approve_minutes)
    from public.establishments e
    where e.id = est and o.establishment_id = est and e.auto_approve_enabled and o.status = 'pending'
      and not exists (select 1 from public.deliveries d join public.tabs t on t.id = o.tab_id where d.order_id = o.id and d.pay = 'online' and t.status = 'open')
      and o.waiting_since <= now() - make_interval(mins => e.auto_approve_minutes)
    returning o.id)
  update public.order_items i set progress = 'preparing' from due where i.order_id = due.id
$$;

-- Igual à anterior, mais a resposta 'delivery'.
create or replace function public.step_order(target uuid, at_station text, from_step text, forward boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders := private.lock_order(target);
  mine text; crew boolean; floor boolean; allowed boolean; next_step text;
begin
  if o.id is null then return 'forbidden'; end if;
  mine := private.role_in(o.establishment_id)::text;
  floor := mine in ('owner', 'manager', 'waiter');
  crew := mine in ('owner', 'manager') or mine = at_station;

  if from_step = 'pending' and forward then
    if not floor and not (mine in ('kitchen', 'bar')
      and exists (select 1 from public.order_items i where i.order_id = target and i.station = mine)) then return 'forbidden'; end if;
    if o.status <> 'pending' then return 'stale'; end if;
    update public.orders set status = 'preparing', approved_at = now(), approved_by = private.uid() where id = target;
    update public.order_items set progress = 'preparing' where order_id = target;
    return 'ok';
  end if;

  -- Daí em diante quem anda o pedido de delivery é a tela de Entregas.
  if from_step in ('ready', 'delivered') and exists (
    select 1 from public.deliveries d where d.order_id = target and (forward or d.status <> 'waiting')) then return 'delivery'; end if;

  allowed := at_station in ('kitchen', 'bar') and case
    when from_step = 'preparing' then crew or (floor and not forward)
    when from_step = 'ready' then case when forward then floor else crew end
    when from_step = 'delivered' then floor and not forward
    else false end;
  if allowed is not true then return 'forbidden'; end if;
  if o.status in ('pending', 'cancelled') or not exists (
    select 1 from public.order_items i where i.order_id = target and i.station = at_station and i.progress = from_step) then
    return 'stale';
  end if;

  if from_step = 'preparing' and not forward then
    if exists (select 1 from public.order_items i where i.order_id = target and i.progress <> 'preparing') then return 'busy'; end if;
    -- O prazo da aprovação automática recomeça; senão o pedido andaria de novo na mesma hora.
    update public.orders set status = 'pending', approved_at = null, approved_by = null, waiting_since = now() where id = target;
    update public.order_items set progress = 'queued' where order_id = target;
    return 'ok';
  end if;

  next_step := case when forward and from_step = 'preparing' then 'ready' when forward then 'delivered'
    when from_step = 'ready' then 'preparing' else 'ready' end;
  update public.order_items set progress = next_step,
    ready_at = case when from_step = 'preparing' then now() when next_step = 'preparing' then null else ready_at end,
    ready_by = case when from_step = 'preparing' then private.uid() when next_step = 'preparing' then null else ready_by end,
    delivered_at = case when next_step = 'delivered' then now() end,
    delivered_by = case when next_step = 'delivered' then private.uid() end
  where order_id = target and station = at_station and progress = from_step;
  perform private.sync_order(target);
  return 'ok';
end $$;

create or replace function public.order_board(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', o.id, 'number', o.number, 'spot', o.spot_name, 'status', o.status, 'note', o.note, 'totalCents', o.total_cents,
      'time', to_char(o.created_at at time zone 'America/Bahia', 'DD/MM HH24:MI'),
      'autoAt', case when o.status = 'pending' and e.auto_approve_enabled then
        to_char((o.waiting_since + make_interval(mins => e.auto_approve_minutes)) at time zone 'America/Bahia', 'HH24:MI') end,
      'customer', (select c.customer_name from public.customer_sessions c where c.id = o.session_id),
      -- O número só vai para quem fala com o cliente.
      'whatsapp', case when private.has_role(est, 'owner', 'manager', 'waiter', 'cashier') then
        (select c.customer_whatsapp from public.customer_sessions c where c.id = o.session_id) end,
      'delivery', (select jsonb_build_object('status', d.status, 'pay', d.pay, 'paid', t.status = 'closed', 'feeCents', d.fee_cents,
          'courier', (select f.username from public.profiles f where f.user_id = d.courier_id),
          'address', case when private.has_role(est, 'owner', 'manager', 'waiter', 'cashier') then concat_ws('. ', nullif(d.address, ''), nullif(d.reference, '')) end)
        from public.deliveries d join public.tabs t on t.id = o.tab_id where d.order_id = o.id),
      -- Quem confirmou só conta como garçom se não for da cozinha nem do bar.
      'waiter', (select f.username from public.profiles f where f.user_id = o.approved_by and not exists (
        select 1 from public.memberships m where m.user_id = f.user_id and m.establishment_id = est and m.role in ('kitchen', 'bar'))),
      'items', (select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.product_name, 'quantity', i.quantity, 'station', i.station,
          'progress', i.progress, 'doneness', i.doneness,
          'options', (select coalesce(jsonb_agg(x->>'name'), '[]'::jsonb) from jsonb_array_elements(i.options) x),
          'readyAt', to_char(i.ready_at at time zone 'America/Bahia', 'HH24:MI'),
          'readyBy', (select f.username from public.profiles f where f.user_id = i.ready_by),
          'deliveredAt', to_char(i.delivered_at at time zone 'America/Bahia', 'HH24:MI'),
          'deliveredBy', (select f.username from public.profiles f where f.user_id = i.delivered_by))
        order by i.product_name, i.id) from public.order_items i where i.order_id = o.id))
    order by o.created_at, o.number), '[]'::jsonb)
  from public.establishments e
  join lateral (
    (select * from public.orders a where a.establishment_id = est and a.status not in ('delivered', 'cancelled'))
    union all
    (select * from public.orders b where b.establishment_id = est and b.status in ('delivered', 'cancelled') order by b.created_at desc limit 30)
  ) o on true
  where e.id = est and private.role_in(est) <> 'courier'
$$;

create or replace function public.staff_feed(est uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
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
      || coalesce((select string_agg(c.id::text, ',' order by c.id) from public.waiter_calls c
        where c.establishment_id = est and c.resolved_at is null), '')
      || coalesce((select string_agg(t.id::text || t.status || t.service_waived::text || (t.bill_requested_at is not null)::text
            || (select count(*) from public.payments p where p.tab_id = t.id and p.voided_at is null), ',' order by t.id)
        from public.tabs t where t.establishment_id = est and t.opened_at > now() - interval '1 day'), '')
      || coalesce((select string_agg(p.id::text || coalesce(p.hold, ''), ',' order by p.id) from public.spots p where p.establishment_id = est), '')
      || coalesce((select string_agg(w.id::text || w.status || coalesce(w.spot_id::text, ''), ',' order by w.id)
        from public.waitlist_entries w where money and w.establishment_id = est), '')
      || coalesce((select string_agg(d.order_id::text || d.status || coalesce(d.courier_id::text, ''), ',' order by d.order_id)
        from public.deliveries d where d.establishment_id = est and d.created_at > now() - interval '1 day'), '')),
    'alerts', coalesce((select jsonb_agg(a.key) from (
        select 'novo:' || o.id as key from public.orders o where o.establishment_id = est and o.status = 'pending'
          and (floor or exists (select 1 from public.order_items i where i.order_id = o.id and i.station = mine::text))
        union all
        select 'chamada:' || c.id from public.waiter_calls c where floor and c.establishment_id = est and c.resolved_at is null
        union all
        select 'conta:' || t.id from public.tabs t where money and t.establishment_id = est and t.status = 'open' and t.bill_requested_at is not null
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
end $$;

create or replace function public.list_tabs(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'spot', t.spot_name, 'status', t.status, 'waived', t.service_waived,
      'billRequested', t.bill_requested_at is not null,
      'opened', to_char(t.opened_at at time zone 'America/Bahia', 'HH24:MI'),
      'subtotal', v.subtotal, 'service', v.service, 'total', v.total, 'paid', v.paid,
      'items', coalesce((select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity,
            'cents', i.unit_price_cents * i.quantity) order by o.number, i.product_name, i.id)
          from public.orders o join public.order_items i on i.order_id = o.id
          where o.tab_id = t.id and o.status <> 'cancelled'), '[]'::jsonb)
        || coalesce((select jsonb_agg(jsonb_build_object('name', 'Taxa de entrega', 'quantity', 1, 'cents', d.fee_cents))
          from public.orders o join public.deliveries d on d.order_id = o.id where o.tab_id = t.id and o.status <> 'cancelled' and d.fee_cents > 0), '[]'::jsonb),
      'payments', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'method', p.method, 'cents', p.amount_cents, 'online', p.charge_id is not null,
            'by', (select f.username from public.profiles f where f.user_id = p.created_by)) order by p.created_at)
          from public.payments p where p.tab_id = t.id and p.voided_at is null), '[]'::jsonb))
    order by t.status desc, t.bill_requested_at nulls last, t.opened_at), '[]'::jsonb)
  from public.tabs t cross join lateral private.tab_totals(t.id) v
  where t.establishment_id = est and private.has_role(est, 'owner', 'manager', 'cashier', 'waiter')
    and (t.status = 'open' or t.closed_at > now() - interval '12 hours')
$$;

-- Com `target`, cobra o pedido de delivery de quem pediu; sem ele, a comanda da mesa, como antes.
drop function private.start_charge(text, integer, text);
create function private.start_charge(hash text, parts integer, pay_kind text, target uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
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
  if not exists (select 1 from public.payment_accounts where establishment_id = s.establishment_id) then
    return jsonb_build_object('error', 'off');
  end if;
  select * into t from public.tabs where (spot_id = s.spot_id or id = s.tab_id) and status = 'open' for update;
  if not found then return jsonb_build_object('error', 'paid'); end if;
  select * into v from private.tab_totals(t.id);
  if v.total <= v.paid then return jsonb_build_object('error', 'paid'); end if;
  -- O que outra pessoa do mesmo local está pagando agora não é cobrado de novo.
  select coalesce(sum(x.amount_cents), 0) into others from public.online_charges x
    where x.tab_id = t.id and x.status in ('creating', 'pending') and x.session_id is distinct from s.session_id
      and x.created_at > now() - interval '10 minutes';
  cents := least(ceil((v.total - v.paid)::numeric / greatest(1, least(coalesce(parts, 1), 10)))::integer, v.total - v.paid - others);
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
end $$;

create or replace function private.claim_charges(est uuid, hash text) returns TABLE(id uuid, establishment_id uuid, order_id text, cents integer)
language sql security definer set search_path = '' as $$
  update public.online_charges c set checked_at = now()
  where c.id in (
    select x.id from public.online_charges x
    where x.establishment_id = coalesce(est, (select s.establishment_id from public.customer_sessions s where s.token_hash = hash and s.expires_at > now())) and x.status = 'pending'
      and (x.checked_at is null or x.checked_at < now() - greatest(interval '6 seconds', (now() - x.created_at) / 50))
    order by x.checked_at nulls first limit 5 for update skip locked)
  returning c.id, c.establishment_id, c.mp_order_id, c.amount_cents
$$;

revoke execute on function private.meters(double precision, double precision, double precision, double precision), private.delivery_ended(),
  private.delivery_session(text, text), private.delivery_menu(text, text), private.place_delivery(text, text, uuid, jsonb, jsonb, text),
  private.delivery_track(text, text, uuid), private.start_charge(text, integer, text, uuid), public.delivery_board(uuid),
  public.delivery_step(uuid, text, uuid, text), public.courier_position(uuid, double precision, double precision, integer) from public;
grant execute on function private.delivery_menu(text, text), private.place_delivery(text, text, uuid, jsonb, jsonb, text),
  private.delivery_track(text, text, uuid), private.start_charge(text, integer, text, uuid) to app_server;
grant execute on function public.delivery_board(uuid), public.delivery_step(uuid, text, uuid, text),
  public.courier_position(uuid, double precision, double precision, integer) to app_user;
