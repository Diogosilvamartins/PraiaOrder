-- Garçom da mesa, eventos no cardápio, página de apresentação e sair da mesa.
-- A versão anterior do app continua funcionando depois desta migração.

-- Garçom da mesa: o primeiro que atende fica responsável até a mesa ser liberada.
alter table public.establishments add column calls_to_waiter boolean not null default false;
grant update (calls_to_waiter) on public.establishments to app_user;
alter table public.spots add column waiter_id uuid,
  add foreign key (establishment_id, waiter_id) references public.memberships (establishment_id, user_id) on delete set null (waiter_id);

create function private.take_spot(spot uuid, who uuid) returns void
language sql security definer set search_path = '' as $$
  update public.spots p set waiter_id = who where p.id = spot and p.waiter_id is null
    and exists (select 1 from public.memberships m where m.establishment_id = p.establishment_id and m.user_id = who and m.role = 'waiter')
$$;

create function private.waiter_took_call() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.take_spot(new.spot_id, new.resolved_by);
  return null;
end $$;
create trigger take_spot after update of resolved_by on public.waiter_calls
  for each row when (new.resolved_by is not null) execute function private.waiter_took_call();

-- Confirmar um pedido ou lançar um para a mesa também é atender.
create function private.waiter_took_order() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.take_spot(t.spot_id, coalesce(new.approved_by, new.created_by)) from public.tabs t where t.id = new.tab_id;
  return null;
end $$;
create trigger take_spot after insert or update of approved_by on public.orders
  for each row when (coalesce(new.approved_by, new.created_by) is not null) execute function private.waiter_took_order();

-- Liberou a mesa, ou sentou gente nova depois da conta paga: ninguém é responsável por ela ainda.
create function private.release_waiter() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.waiter_id := null;
  return new;
end $$;
create trigger release_waiter before update of hold on public.spots
  for each row when ((new.hold is null and old.hold is not null) or (old.hold = 'paid' and new.hold = 'occupied')) execute function private.release_waiter();

-- O dono e o gerente escolhem qualquer um; o garçom só assume ou larga a mesa.
create function public.set_spot_waiter(target uuid, person uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare s public.spots; mine text;
begin
  select * into s from public.spots p where p.id = target for update;
  mine := private.role_in(s.establishment_id)::text;
  if mine is null or mine not in ('owner', 'manager', 'waiter') then return 'forbidden'; end if;
  if mine = 'waiter' and person is distinct from private.uid() and not (person is null and s.waiter_id = private.uid()) then return 'forbidden'; end if;
  if person is not null and not exists (select 1 from public.memberships m
    where m.establishment_id = s.establishment_id and m.user_id = person and m.role in ('owner', 'manager', 'waiter')) then return 'bad'; end if;
  update public.spots set waiter_id = person where id = target;
  return 'ok';
end $$;

-- Para quem este chamado toca. Sem garçom na mesa, ou sem resposta em 2 minutos, toca para todos: o cliente não pode ficar esperando.
create function private.call_rings(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not e.calls_to_waiter or p.waiter_id is null or p.waiter_id = private.uid() or c.created_at < now() - interval '2 minutes'
    or not exists (select 1 from public.memberships m where m.establishment_id = c.establishment_id and m.user_id = p.waiter_id and m.role in ('owner', 'manager', 'waiter'))
  from public.waiter_calls c join public.establishments e on e.id = c.establishment_id join public.spots p on p.id = c.spot_id
  where c.id = target
$$;

-- O garçom vê os chamados que tocam para ele; os outros perfis veem todos.
create function public.open_calls(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'spot_name', c.spot_name, 'time', to_char(c.created_at at time zone 'America/Bahia', 'HH24:MI'),
      'waiter', (select f.username from public.profiles f where f.user_id = p.waiter_id)) order by c.created_at), '[]'::jsonb)
  from public.waiter_calls c join public.spots p on p.id = c.spot_id
  where c.establishment_id = est and c.resolved_at is null and private.has_role(est, 'owner', 'manager', 'cashier', 'waiter', 'kitchen', 'bar')
    and (private.role_in(est) <> 'waiter' or private.call_rings(c.id))
$$;

create function public.floor_waiters(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', m.user_id, 'name', f.username) order by m.role <> 'waiter', f.username), '[]'::jsonb)
  from public.memberships m join public.profiles f on f.user_id = m.user_id
  where m.establishment_id = est and m.role in ('owner', 'manager', 'waiter') and private.has_role(est, 'owner', 'manager')
$$;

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
      || coalesce((select string_agg(c.id::text || coalesce(c.customer_name, '') || coalesce(c.cash_for_cents, -1), ',' order by c.id)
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

CREATE OR REPLACE FUNCTION public.floor_map(est uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'spots', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', p.id, 'label', p.label, 'seats', p.seats, 'hold', coalesce(p.hold, 'free'),
          'status', case when t.bill_requested_at is not null then 'bill' when t.id is not null then 'occupied' else coalesce(p.hold, 'free') end,
          'since', to_char(coalesce(t.opened_at, case when p.hold is not null then p.hold_since end) at time zone 'America/Bahia', 'HH24:MI'),
          'waiter', (select jsonb_build_object('id', f.user_id, 'name', f.username) from public.profiles f where f.user_id = p.waiter_id),
          'call', (select c.id from public.waiter_calls c where c.spot_id = p.id and c.resolved_at is null order by c.created_at limit 1),
          'tab', case when t.id is not null then (select jsonb_build_object('due', v.total - v.paid,
              'items', coalesce((select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity, 'progress', i.progress) order by o.number, i.product_name, i.id)
                from public.orders o join public.order_items i on i.order_id = o.id where o.tab_id = t.id and o.status <> 'cancelled'), '[]'::jsonb))
            from private.tab_totals(t.id) v) end,
          'group', (select jsonb_build_object('id', w.id, 'name', w.name, 'party', w.party_size)
            from public.waitlist_entries w where w.spot_id = p.id and w.status = 'called' limit 1))
        order by length(p.label), p.label)
      from public.spots p left join lateral (select * from public.tabs x where x.spot_id = p.id and x.status = 'open' limit 1) t on true
      where p.sector_id = s.id and p.active), '[]'::jsonb)) order by s.created_at), '[]'::jsonb)
  from public.sectors s
  where s.establishment_id = est and private.has_role(est, 'owner', 'manager', 'cashier', 'waiter')
$function$;

-- Eventos e promoções que aparecem para o cliente.
create table public.establishment_events (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 80),
  description text not null default '' check (char_length(description) <= 300),
  -- Vazio é uma promoção sem data, que fica até ser desligada.
  starts_at timestamptz,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, establishment_id)
);
create index establishment_events_place on public.establishment_events (establishment_id);
create table public.event_images (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  event_id uuid not null unique,
  data bytea not null check (octet_length(data) between 1 and 600000 and substring(data from 1 for 3) = '\xffd8ff'),
  foreign key (event_id, establishment_id) references public.establishment_events (id, establishment_id) on delete cascade
);
create index event_images_place on public.event_images (establishment_id);

do $$
declare t text;
begin
  foreach t in array array['establishment_events', 'event_images'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public', t);
    execute format('create policy owner_functions on public.%I to %I using (true) with check (true)', t, current_user);
    execute format('create policy %I on public.%I to app_user using (private.role_in(establishment_id) in (''owner'', ''manager'')) with check (private.role_in(establishment_id) in (''owner'', ''manager''))', t || '_managers', t);
  end loop;
end $$;
grant select, delete, insert (establishment_id, title, description, starts_at), update (title, description, starts_at, active) on public.establishment_events to app_user;
grant select (id, establishment_id, event_id), insert (establishment_id, event_id, data), delete on public.event_images to app_user;

-- Um evento some sozinho 6 horas depois de começar.
create function private.events(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'title', v.title, 'description', v.description, 'startsAt', v.starts_at,
      'image', (select i.id from public.event_images i where i.event_id = v.id)) order by v.starts_at nulls last, v.created_at), '[]'::jsonb)
  from public.establishment_events v
  where v.establishment_id = est and v.active and (v.starts_at is null or v.starts_at > now() - interval '6 hours')
$$;

CREATE OR REPLACE FUNCTION private.about(est uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object('name', e.name, 'prepMinutes', e.prep_minutes,
    'description', coalesce(p.description, ''), 'whatsapp', p.whatsapp, 'address', coalesce(p.address, ''), 'landmark', coalesce(p.landmark, ''),
    'logo', (select i.id from public.establishment_images i where i.establishment_id = est and i.kind = 'logo'),
    'banner', (select i.id from public.establishment_images i where i.establishment_id = est and i.kind = 'banner'),
    'events', private.events(est))
  from public.establishments e left join public.establishment_profiles p on p.establishment_id = e.id
  where e.id = est
$function$;

CREATE OR REPLACE FUNCTION private.image(image uuid)
 RETURNS bytea
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select i.data from (
    select x.establishment_id, x.data from public.establishment_images x where x.id = image
    union all
    select x.establishment_id, x.data from public.product_images x where x.id = image
    union all
    select x.establishment_id, x.data from public.event_images x where x.id = image) i
  join public.establishments e on e.id = i.establishment_id and e.status = 'active'
$function$;

-- Página de apresentação: um endereço curto com o nome. Mudar o nome não muda o endereço, que já pode estar divulgado.
create function private.slugify(name text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(nullif(btrim(left(regexp_replace(translate(lower(name), 'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn'), '[^a-z0-9]+', '-', 'g'), 50), '-'), ''), 'loja')
$$;
create function private.free_slug(name text) returns text
language plpgsql security definer set search_path = '' as $$
declare base text := private.slugify(name); candidate text := base; n integer := 1;
begin
  -- Dois cadastros com o mesmo nome ao mesmo tempo não pegam o mesmo endereço.
  perform pg_advisory_xact_lock(hashtextextended('slug:' || base, 0));
  while exists (select 1 from public.establishments e where e.slug = candidate) loop
    n := n + 1;
    candidate := base || '-' || n;
  end loop;
  return candidate;
end $$;
alter table public.establishments add column slug text unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
do $$
declare e record;
begin
  for e in select id, name from public.establishments where slug is null order by created_at, id loop
    update public.establishments set slug = private.free_slug(e.name) where id = e.id;
  end loop;
end $$;
alter table public.establishments alter column slug set not null;
create function private.give_slug() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.slug := private.free_slug(new.name);
  return new;
end $$;
create trigger give_slug before insert on public.establishments for each row execute function private.give_slug();

-- Só o que o cliente já pode ver no cardápio.
create function private.storefront(address text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('code', e.queue_code, 'about', private.about(e.id), 'delivery', e.delivery_enabled,
    'open', private.is_open(e.id), 'opens', private.next_opening(e.id), 'menu', private.sale_menu(e.id),
    'hours', case when e.hours_enabled then coalesce((select jsonb_agg(jsonb_build_object('weekday', h.weekday, 'opens', to_char(h.opens, 'HH24:MI'), 'closes', to_char(h.closes, 'HH24:MI')) order by h.weekday)
      from public.opening_hours h where h.establishment_id = e.id), '[]'::jsonb) else '[]'::jsonb end)
  from public.establishments e where e.slug = address and e.status = 'active'
$$;

-- O cliente sai da mesa no próprio celular. A conta e os pedidos continuam na mesa.
create function private.leave_table(hash text) returns text
language sql security definer set search_path = '' as $$
  update public.customer_sessions set expires_at = now() where id in (select v.session_id from private.session_of(hash) v);
  select 'ok'
$$;

revoke all on function private.take_spot(uuid, uuid), private.waiter_took_call(), private.waiter_took_order(), private.release_waiter(),
  private.call_rings(uuid), private.events(uuid), private.slugify(text), private.free_slug(text), private.give_slug(),
  private.storefront(text), private.leave_table(text),
  public.set_spot_waiter(uuid, uuid), public.open_calls(uuid), public.floor_waiters(uuid) from public;
grant execute on function public.set_spot_waiter(uuid, uuid), public.open_calls(uuid), public.floor_waiters(uuid) to app_user;
grant execute on function private.storefront(text), private.leave_table(text) to app_server;
