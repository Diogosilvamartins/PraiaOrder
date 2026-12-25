-- Quadro de pedidos: aguardando, preparando e pronto, com avançar e voltar uma etapa.
-- Também: quem preparou e entregou e a que horas, ponto da carne, horário de funcionamento e pedido mínimo.

alter table public.orders add column waiting_since timestamptz not null default now();
update public.orders set waiting_since = created_at;
alter table public.order_items
  add column ready_at timestamptz, add column ready_by uuid,
  add column delivered_at timestamptz, add column delivered_by uuid,
  add column doneness text;

create function private.doneness_points() returns text[]
language sql immutable set search_path = '' as $$
  select array['Mal passada', 'Ao ponto', 'Bem passada']
$$;
alter table public.products add column asks_doneness boolean not null default false;
grant insert (asks_doneness), update (asks_doneness) on public.products to app_user;

-- "Confirmado" deixa de existir: confirmar já é começar a preparar.
update public.order_items i set progress = 'preparing' from public.orders o
  where o.id = i.order_id and i.progress = 'queued' and o.status in ('approved', 'preparing', 'ready');
update public.orders set status = 'preparing' where status = 'approved';

-- Nome e WhatsApp de quem pede, por sessão de mesa. O cliente informa; ninguém confere se o número é dele.
alter table public.customer_sessions
  add column customer_name text check (char_length(customer_name) between 2 and 60),
  add column customer_whatsapp text check (customer_whatsapp ~ '^[1-9][0-9]{7,14}$');

create function private.identify_customer(hash text, name text, whatsapp text) returns text
language plpgsql security definer set search_path = '' as $$
declare v record;
begin
  select * into v from private.session_of(hash);
  if not found then return 'session'; end if;
  update public.customer_sessions set customer_name = name, customer_whatsapp = whatsapp where id = v.session_id;
  return 'ok';
end $$;

-- Horário e mínimo começam desligados: nada muda até o dono ligar.
alter table public.establishments
  add column hours_enabled boolean not null default false,
  add column min_order_enabled boolean not null default false,
  add column min_order_cents integer not null default 0 check (min_order_cents between 0 and 1000000);
grant update (hours_enabled, min_order_enabled, min_order_cents) on public.establishments to app_user;

create table public.opening_hours (
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  -- 0 é domingo. Dia sem linha é dia fechado.
  weekday integer not null check (weekday between 0 and 6),
  opens time not null,
  -- Menor ou igual à abertura: fecha no dia seguinte.
  closes time not null,
  primary key (establishment_id, weekday)
);
alter table public.opening_hours enable row level security;
alter table public.opening_hours force row level security;
revoke all on public.opening_hours from public;
do $$ begin
  execute format('create policy owner_functions on public.opening_hours to %I using (true) with check (true)', current_user);
end $$;
grant select, insert, delete on public.opening_hours to app_user;
create policy opening_hours_select on public.opening_hours for select to app_user using (private.role_in(establishment_id) is not null);
create policy opening_hours_insert on public.opening_hours for insert to app_user with check (private.role_in(establishment_id) = 'owner');
create policy opening_hours_delete on public.opening_hours for delete to app_user using (private.role_in(establishment_id) = 'owner');

create function private.is_open(est uuid, at timestamptz default now()) returns boolean
language sql stable security definer set search_path = '' as $$
  select not e.hours_enabled or exists (
    select 1 from public.opening_hours h
    cross join (select at at time zone 'America/Bahia' as t) n
    where h.establishment_id = est and case
      when h.closes > h.opens then h.weekday = extract(dow from n.t) and n.t::time >= h.opens and n.t::time < h.closes
      else (h.weekday = extract(dow from n.t) and n.t::time >= h.opens)
        or (h.weekday = extract(dow from n.t - interval '1 day') and n.t::time < h.closes) end)
  from public.establishments e where e.id = est
$$;

-- Quando abre de novo: dias a partir de hoje, dia da semana e hora. Nulo se está aberto.
create function private.next_opening(est uuid, at timestamptz default now()) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('days', d, 'weekday', h.weekday, 'time', to_char(h.opens, 'HH24:MI'))
  from (select at at time zone 'America/Bahia' as t) n
  cross join generate_series(0, 7) d
  join public.opening_hours h on h.establishment_id = est and h.weekday = extract(dow from n.t + make_interval(days => d))
  where not private.is_open(est, at) and (d > 0 or h.opens > n.t::time)
  order by d limit 1
$$;

create or replace function private.approve_due(est uuid) returns void
language sql security definer set search_path = '' as $$
  with due as (
    update public.orders o set status = 'preparing', approved_at = o.waiting_since + make_interval(mins => e.auto_approve_minutes)
    from public.establishments e
    where e.id = est and o.establishment_id = est and e.auto_approve_enabled and o.status = 'pending'
      and o.waiting_since <= now() - make_interval(mins => e.auto_approve_minutes)
    returning o.id)
  update public.order_items i set progress = 'preparing' from due where i.order_id = due.id
$$;

drop function public.decide_order(uuid, boolean);
drop function public.prepare_order(uuid, text, text);
drop function public.deliver_order(uuid, text);

-- Anda ou volta uma etapa. `from_step` é a etapa que a pessoa viu: toque repetido ou atrasado não faz nada.
-- Aguardando vale para o pedido inteiro; dali em diante, cozinha e bar andam separados.
-- Respostas: 'ok', 'stale', 'forbidden' ou 'busy' (a outra parte do pedido já andou).
create function public.step_order(target uuid, at_station text, from_step text, forward boolean) returns text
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

create function public.reject_order(target uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare o public.orders := private.lock_order(target);
begin
  if o.id is null or not private.has_role(o.establishment_id, 'owner', 'manager', 'waiter') then return 'forbidden'; end if;
  if o.status <> 'pending' then return 'stale'; end if;
  update public.orders set status = 'cancelled', approved_by = private.uid() where id = target;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (o.establishment_id, private.uid(), 'order.rejected', jsonb_build_object('order_id', target, 'number', o.number));
  return 'ok';
end $$;

-- Pedidos em aberto e os 30 últimos encerrados. É função porque cozinha e garçom não leem os perfis
-- uns dos outros: daqui sai só o nome de quem mexeu no pedido.
create function public.order_board(est uuid) returns jsonb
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
  where e.id = est and private.role_in(est) is not null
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
        from public.tabs t where t.establishment_id = est and t.opened_at > now() - interval '1 day'), '')),
    'alerts', coalesce((select jsonb_agg(a.key) from (
        select 'novo:' || o.id as key from public.orders o where o.establishment_id = est and o.status = 'pending'
          and (floor or exists (select 1 from public.order_items i where i.order_id = o.id and i.station = mine::text))
        union all
        select 'chamada:' || c.id from public.waiter_calls c where floor and c.establishment_id = est and c.resolved_at is null
        union all
        select 'conta:' || t.id from public.tabs t where money and t.establishment_id = est and t.status = 'open' and t.bill_requested_at is not null
        union all
        select distinct 'pronto:' || o.id || ':' || i.station from public.orders o join public.order_items i on i.order_id = o.id
          where floor and o.establishment_id = est and o.status not in ('pending', 'delivered', 'cancelled') and i.progress = 'ready'
        union all
        select distinct 'preparar:' || o.id || ':' || i.station from public.orders o join public.order_items i on i.order_id = o.id
          where mine::text = i.station and o.establishment_id = est and o.status in ('preparing', 'ready') and i.progress = 'preparing'
      ) a), '[]'::jsonb));
end $$;

create or replace function private.customer_feed(hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v record;
begin
  select * into v from private.session_of(hash);
  if not found then return null; end if;
  perform private.approve_due(v.establishment_id);
  return jsonb_build_object(
    'calling', exists (select 1 from public.waiter_calls c where c.spot_id = v.spot_id and c.resolved_at is null),
    'rev', md5(coalesce((select string_agg(o.id::text || o.status, ',' order by o.id) from public.orders o where o.session_id = v.session_id), '')
      || (select count(*) from public.waiter_calls c where c.spot_id = v.spot_id and c.resolved_at is null)
      || private.is_open(v.establishment_id)::text
      || coalesce(private.customer_tab(hash)::text, '')));
end $$;

create or replace function private.customer_view(hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'sessionId', v.session_id, 'spotId', v.spot_id, 'establishment', v.establishment_name, 'spot', v.spot_name,
    'identified', (select c.customer_name is not null and c.customer_whatsapp is not null from public.customer_sessions c where c.id = v.session_id),
    'open', private.is_open(v.establishment_id), 'opens', private.next_opening(v.establishment_id),
    'minimumCents', (select case when e.min_order_enabled then e.min_order_cents else 0 end from public.establishments e where e.id = v.establishment_id),
    'menu', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'products', (
        select jsonb_agg(jsonb_build_object(
          'id', p.id, 'name', p.name, 'description', p.description, 'priceCents', p.price_cents, 'asksDoneness', p.asks_doneness, 'station', p.station,
          'options', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'priceCents', o.price_cents) order by o.name, o.id)
            from public.product_options o where o.product_id = p.id), '[]'::jsonb)) order by p.name, p.id)
        from public.products p where p.category_id = c.id and p.available)) order by c.created_at, c.id)
      from public.categories c where c.establishment_id = v.establishment_id
        and exists (select 1 from public.products p where p.category_id = c.id and p.available)), '[]'::jsonb),
    'orders', coalesce((select jsonb_agg(jsonb_build_object(
        'id', o.id, 'number', o.number, 'status', o.status, 'totalCents', o.total_cents,
        'items', (select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity) order by i.product_name, i.id)
          from public.order_items i where i.order_id = o.id)) order by o.number desc)
      from public.orders o where o.session_id = v.session_id), '[]'::jsonb))
  from private.session_of(hash) v
$$;

-- Itens: [{"productId": uuid, "quantity": 1..20, "optionIds": [uuid], "doneness": texto}]. Preço nunca vem de fora.
create or replace function private.place_order(hash text, key uuid, items jsonb, order_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v record; item jsonb; product public.products; chosen jsonb; wanted uuid[]; qty integer;
  extra integer; total integer := 0; new_id uuid; new_number integer; minimum integer; tab uuid; point text;
begin
  select * into v from private.session_of(hash);
  if not found then return jsonb_build_object('error', 'session'); end if;
  -- Serializa os envios da mesma sessão: a repetição espera o primeiro e devolve o mesmo pedido.
  perform pg_advisory_xact_lock(hashtextextended(v.session_id::text, 0));
  select o.number into new_number from public.orders o where o.session_id = v.session_id and o.idempotency_key = key;
  if found then return jsonb_build_object('number', new_number); end if;
  if not exists (select 1 from public.customer_sessions c where c.id = v.session_id and c.customer_name is not null and c.customer_whatsapp is not null) then
    return jsonb_build_object('error', 'identify');
  end if;
  -- Depois da repetição: um envio que chegou antes de fechar continua valendo.
  if not private.is_open(v.establishment_id) then return jsonb_build_object('error', 'closed'); end if;
  -- Por local também: abrir sessões novas com o mesmo QR não aumenta o limite.
  perform pg_advisory_xact_lock(hashtextextended(v.spot_id::text, 1));
  if (select count(*) from public.orders o where o.session_id = v.session_id and o.created_at > now() - interval '5 minutes') >= 5
    or (select count(*) from public.orders o join public.customer_sessions c on c.id = o.session_id
        where c.spot_id = v.spot_id and o.created_at > now() - interval '5 minutes') >= 10 then
    return jsonb_build_object('error', 'too_many');
  end if;
  if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 30 then
    return jsonb_build_object('error', 'invalid');
  end if;

  insert into private.order_counters as c (establishment_id, last_number) values (v.establishment_id, 1)
    on conflict (establishment_id) do update set last_number = c.last_number + 1 returning last_number into new_number;
  insert into public.orders (establishment_id, session_id, idempotency_key, number, spot_name, total_cents, note)
  values (v.establishment_id, v.session_id, key, new_number, v.spot_name, 0, left(btrim(coalesce(order_note, '')), 200))
  returning id, tab_id into new_id, tab;

  for item in select * from jsonb_array_elements(items) loop
    qty := (item->>'quantity')::integer;
    select * into product from public.products p
    where p.id = (item->>'productId')::uuid and p.establishment_id = v.establishment_id and p.available;
    wanted := array(select distinct value::uuid from jsonb_array_elements_text(coalesce(item->'optionIds', '[]')));
    select coalesce(jsonb_agg(jsonb_build_object('name', o.name, 'priceCents', o.price_cents) order by o.name), '[]'),
           coalesce(sum(o.price_cents), 0)
      into chosen, extra from public.product_options o where o.product_id = product.id and o.id = any (wanted);
    if product.id is null or qty is null or qty not between 1 and 20 or jsonb_array_length(chosen) <> cardinality(wanted) then
      raise exception 'indisponivel' using errcode = 'PO001';
    end if;
    point := case when product.asks_doneness then item->>'doneness' end;
    if product.asks_doneness and (point = any (private.doneness_points())) is not true then
      raise exception 'ponto' using errcode = 'PO003';
    end if;
    insert into public.order_items (establishment_id, order_id, product_name, station, unit_price_cents, quantity, options, doneness)
    values (v.establishment_id, new_id, product.name, product.station, product.price_cents + extra, qty, chosen, point);
    total := total + (product.price_cents + extra) * qty;
  end loop;

  update public.orders set total_cents = total where id = new_id;
  -- O mínimo vale para a comanda: quem já pediu pode pedir só mais uma água.
  select e.min_order_cents into minimum from public.establishments e where e.id = v.establishment_id and e.min_order_enabled;
  if found and (select coalesce(sum(o.total_cents), 0) from public.orders o where o.tab_id = tab and o.status <> 'cancelled') < minimum then
    raise exception 'minimo' using errcode = 'PO002';
  end if;
  return jsonb_build_object('number', new_number);
exception
  -- O bloco inteiro volta atrás: não sobra pedido pela metade nem número pulado.
  when sqlstate 'PO001' then return jsonb_build_object('error', 'unavailable_item');
  when sqlstate 'PO002' then return jsonb_build_object('error', 'minimum');
  when sqlstate 'PO003' then return jsonb_build_object('error', 'doneness');
  when invalid_text_representation or numeric_value_out_of_range then return jsonb_build_object('error', 'invalid');
end $$;

revoke execute on function private.identify_customer(text, text, text), private.doneness_points(), private.is_open(uuid, timestamptz), private.next_opening(uuid, timestamptz),
  public.step_order(uuid, text, text, boolean), public.reject_order(uuid), public.order_board(uuid) from public;
grant execute on function public.step_order(uuid, text, text, boolean), public.reject_order(uuid), public.order_board(uuid) to app_user;
grant execute on function private.identify_customer(text, text, text) to app_server;
