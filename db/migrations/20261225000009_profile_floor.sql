-- Perfil do estabelecimento, controle visual das mesas, lista de espera e gerente cuidando de usuários.
-- O pedido mínimo sai de uso. As colunas min_order_* ficam até a versão antiga do app sair do ar.

-- Usuários: o dono mexe em quem não é dono; o gerente, só em quem está abaixo dele.
create function private.manages(est uuid, target_role public.member_role) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(case private.role_in(est)
    when 'owner' then target_role <> 'owner'
    when 'manager' then target_role not in ('owner', 'manager') end, false)
$$;

create or replace function private.can_manage_account(target uuid, est uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m where m.user_id = target and m.establishment_id = est and private.manages(est, m.role))
    and not exists (select 1 from public.memberships where user_id = target and establishment_id <> est)
    and not exists (select 1 from public.platform_admins where user_id = target)
$$;

create or replace function public.add_staff(est uuid, target uuid, new_role public.member_role) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(target::text, 0));
  if not private.manages(est, new_role)
    or exists (select 1 from public.memberships where user_id = target)
    or exists (select 1 from public.platform_admins where user_id = target) then
    raise exception 'Sem permissão' using errcode = '42501';
  end if;
  insert into public.memberships (establishment_id, user_id, role) values (est, target, new_role);
end $$;

drop policy memberships_update on public.memberships;
create policy memberships_update on public.memberships for update to app_user
  using (private.manages(establishment_id, role)) with check (private.manages(establishment_id, role));
drop policy memberships_delete on public.memberships;
create policy memberships_delete on public.memberships for delete to app_user
  using (private.manages(establishment_id, role));

-- Perfil. Fica fora de `establishments` porque lá a equipe inteira lê a linha, e aqui há CPF ou CNPJ e chave Pix.
alter table public.establishments
  add column accepting_orders boolean not null default true,
  -- 0 é não informar.
  add column prep_minutes integer not null default 0 check (prep_minutes between 0 and 600),
  -- Endereço público da lista de espera.
  add column queue_code text not null unique default replace(gen_random_uuid()::text, '-', '');
grant update (accepting_orders, prep_minutes) on public.establishments to app_user;

create table public.establishment_profiles (
  establishment_id uuid primary key references public.establishments (id) on delete cascade,
  description text not null default '' check (char_length(description) <= 500),
  legal_name text not null default '' check (char_length(legal_name) <= 120),
  -- CPF, ou CNPJ, que desde julho de 2026 também pode ter letras.
  document text check (document ~ '^([0-9]{11}|[0-9A-Z]{12}[0-9]{2})$'),
  whatsapp text check (whatsapp ~ '^[1-9][0-9]{7,14}$'),
  zip text check (zip ~ '^[0-9]{8}$'),
  address text not null default '' check (char_length(address) <= 200),
  landmark text not null default '' check (char_length(landmark) <= 200),
  pix_key text not null default '' check (char_length(pix_key) <= 120)
);

-- Logo e capa, já reduzidas no aparelho. Trocar a imagem cria outro id, então o navegador pode guardar para sempre.
create table public.establishment_images (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  kind text not null check (kind in ('logo', 'banner')),
  -- Só JPEG: o aparelho converte antes de enviar.
  data bytea not null check (octet_length(data) between 1 and 600000 and substring(data from 1 for 3) = '\xffd8ff'),
  unique (establishment_id, kind)
);

create table public.waitlist_entries (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 2 and 60),
  whatsapp text check (whatsapp ~ '^[1-9][0-9]{7,14}$'),
  party_size integer not null check (party_size between 1 and 50),
  status text not null default 'waiting' check (status in ('waiting', 'called', 'seated', 'cancelled')),
  spot_id uuid references public.spots (id) on delete set null,
  spot_name text,
  -- Quem entrou pelo QR acompanha com um cookie; aqui fica só o hash dele.
  token_hash text unique,
  request_key uuid,
  added_by uuid,
  created_at timestamptz not null default now(),
  called_at timestamptz,
  closed_at timestamptz,
  unique (establishment_id, request_key)
);
create index waitlist_entries_open on public.waitlist_entries (establishment_id, created_at) where status in ('waiting', 'called');

do $$
declare t text;
begin
  foreach t in array array['establishment_profiles', 'establishment_images', 'waitlist_entries'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public', t);
    execute format('create policy owner_functions on public.%I to %I using (true) with check (true)', t, current_user);
  end loop;
end $$;

grant select, insert, update on public.establishment_profiles to app_user;
create policy profiles_read on public.establishment_profiles for select to app_user using (private.role_in(establishment_id) = 'owner');
create policy profiles_insert on public.establishment_profiles for insert to app_user with check (private.role_in(establishment_id) = 'owner');
create policy profiles_update on public.establishment_profiles for update to app_user
  using (private.role_in(establishment_id) = 'owner') with check (private.role_in(establishment_id) = 'owner');

grant select, insert, delete on public.establishment_images to app_user;
create policy images_read on public.establishment_images for select to app_user using (private.role_in(establishment_id) = 'owner');
create policy images_insert on public.establishment_images for insert to app_user with check (private.role_in(establishment_id) = 'owner');
create policy images_delete on public.establishment_images for delete to app_user using (private.role_in(establishment_id) = 'owner');

-- A chave Pix decide para onde vai o dinheiro: a troca fica registrada, sem copiar os dados.
create function private.audit_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (new.establishment_id, private.uid(), 'profile.' || lower(tg_op), jsonb_build_object(
    'pix_key_changed', new.pix_key is distinct from case when tg_op = 'UPDATE' then old.pix_key else '' end,
    'document_changed', new.document is distinct from case when tg_op = 'UPDATE' then old.document end));
  return null;
end $$;
create trigger audit_profile after insert or update on public.establishment_profiles
  for each row execute function private.audit_profile();

create function public.pix_key(est uuid) returns text
language sql stable security definer set search_path = '' as $$
  select nullif(p.pix_key, '') from public.establishment_profiles p
  where p.establishment_id = est and private.has_role(est, 'owner', 'manager', 'cashier', 'waiter')
$$;

-- O que qualquer cliente pode ver do estabelecimento. CPF, CNPJ e chave Pix não saem daqui.
create function private.about(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('name', e.name, 'prepMinutes', e.prep_minutes,
    'description', coalesce(p.description, ''), 'whatsapp', p.whatsapp, 'address', coalesce(p.address, ''), 'landmark', coalesce(p.landmark, ''),
    'logo', (select i.id from public.establishment_images i where i.establishment_id = est and i.kind = 'logo'),
    'banner', (select i.id from public.establishment_images i where i.establishment_id = est and i.kind = 'banner'))
  from public.establishments e left join public.establishment_profiles p on p.establishment_id = e.id
  where e.id = est
$$;

create function private.image(image uuid) returns bytea
language sql stable security definer set search_path = '' as $$
  select i.data from public.establishment_images i
  join public.establishments e on e.id = i.establishment_id and e.status = 'active' where i.id = image
$$;

create or replace function private.is_open(est uuid, at timestamptz default now()) returns boolean
language sql stable security definer set search_path = '' as $$
  select e.accepting_orders and (not e.hours_enabled or exists (
    select 1 from public.opening_hours h
    cross join (select at at time zone 'America/Bahia' as t) n
    where h.establishment_id = est and case
      when h.closes > h.opens then h.weekday = extract(dow from n.t) and n.t::time >= h.opens and n.t::time < h.closes
      else (h.weekday = extract(dow from n.t) and n.t::time >= h.opens)
        or (h.weekday = extract(dow from n.t - interval '1 day') and n.t::time < h.closes) end))
  from public.establishments e where e.id = est
$$;

create or replace function private.next_opening(est uuid, at timestamptz default now()) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('days', d, 'weekday', h.weekday, 'time', to_char(h.opens, 'HH24:MI'))
  from (select at at time zone 'America/Bahia' as t) n
  cross join generate_series(0, 7) d
  join public.opening_hours h on h.establishment_id = est and h.weekday = extract(dow from n.t + make_interval(days => d))
  where (select e.accepting_orders from public.establishments e where e.id = est) and not private.is_open(est, at) and (d > 0 or h.opens > n.t::time)
  order by d limit 1
$$;

-- Controle das mesas. `hold` é o que a comanda não conta: gente sentada que ainda não pediu, reserva,
-- e conta paga com a mesa ainda ocupada. Comanda aberta sempre vale mais que `hold`.
alter table public.spots
  add column hold text check (hold in ('occupied', 'reserved', 'paid')),
  add column hold_since timestamptz,
  add column seats integer not null default 4 check (seats between 1 and 50);
grant insert (seats), update (seats) on public.spots to app_user;

-- Mesas e fila mudam juntas: uma mudança por vez em cada estabelecimento.
create function private.lock_floor(est uuid) returns void
language sql set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended(est::text, 2))
$$;

create function private.is_free(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.spots p where p.id = target and p.active and p.hold is null
    and not exists (select 1 from public.tabs t where t.spot_id = p.id and t.status = 'open'))
$$;

create function private.give_spot(entry uuid, target uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.waitlist_entries w set status = 'called', called_at = now(), spot_id = p.id, spot_name = 'Mesa ' || p.label || ' (' || s.name || ')'
  from public.spots p join public.sectors s on s.id = p.sector_id where w.id = entry and p.id = target;
  update public.spots set hold = 'reserved', hold_since = now() where id = target;
end $$;

-- Mesa que ficou livre chama sozinha o primeiro grupo que cabe nela.
create function private.offer_spot(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare entry uuid;
begin
  if not private.is_free(target) then return; end if;
  select w.id into entry from public.waitlist_entries w join public.spots p on p.id = target and p.establishment_id = w.establishment_id
    where w.status = 'waiting' and w.party_size <= p.seats order by w.created_at, w.id limit 1;
  if found then perform private.give_spot(entry, target); end if;
end $$;

-- O grupo chamado para esta mesa chegou.
create function private.occupy_spot(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.spots set hold = 'occupied', hold_since = now() where id = target and hold is distinct from 'occupied';
  update public.waitlist_entries set status = 'seated', closed_at = now() where spot_id = target and status = 'called';
end $$;

-- `seen` é a situação que a pessoa viu na tela: toque atrasado não desfaz o que outro fez.
-- Respostas: 'ok', 'stale', 'forbidden', 'bad', 'tab_open' (há comanda) ou 'called' (reservada para um grupo da espera).
create function public.hold_spot(target uuid, seen text, next text) returns text
language plpgsql security definer set search_path = '' as $$
declare est uuid; current text;
begin
  select p.establishment_id into est from public.spots p where p.id = target;
  if est is null or not private.has_role(est, 'owner', 'manager', 'cashier', 'waiter') then return 'forbidden'; end if;
  if next is null or next not in ('free', 'occupied', 'reserved') then return 'bad'; end if;
  perform private.lock_floor(est);
  select coalesce(p.hold, 'free') into current from public.spots p where p.id = target;
  if exists (select 1 from public.tabs t where t.spot_id = target and t.status = 'open') then return 'tab_open'; end if;
  if current is distinct from seen then return 'stale'; end if;
  if next = 'occupied' then
    perform private.occupy_spot(target);
    return 'ok';
  end if;
  if exists (select 1 from public.waitlist_entries w where w.spot_id = target and w.status = 'called') then return 'called'; end if;
  update public.spots set hold = nullif(next, 'free'), hold_since = now() where id = target;
  if next = 'free' then perform private.offer_spot(target); end if;
  return 'ok';
end $$;

-- Conta paga não quer dizer mesa vazia: fica "Paga" até alguém liberar, e só então chama a espera.
create function private.tab_closed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.spots set hold = 'paid', hold_since = now() where id = new.spot_id;
  return null;
end $$;
create trigger tab_closed after update of status on public.tabs for each row
  when (old.status = 'open' and new.status = 'closed') execute function private.tab_closed();

-- Setores e mesas ativas, com o que está acontecendo em cada uma. Não devolve o código do QR.
create function public.floor_map(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'spots', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', p.id, 'label', p.label, 'seats', p.seats, 'hold', coalesce(p.hold, 'free'),
          'status', case when t.bill_requested_at is not null then 'bill' when t.id is not null then 'occupied' else coalesce(p.hold, 'free') end,
          'since', to_char(coalesce(t.opened_at, case when p.hold is not null then p.hold_since end) at time zone 'America/Bahia', 'HH24:MI'),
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
$$;

-- Lista de espera. Nome e número só saem por estas funções, e somem um dia depois.
create function private.forget_old_entries(est uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.waitlist_entries where establishment_id = est and created_at < now() - interval '1 day'
$$;

create function public.waitlist(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'whatsapp', w.whatsapp, 'party', w.party_size, 'status', w.status,
      'spot', w.spot_name, 'time', to_char(w.created_at at time zone 'America/Bahia', 'HH24:MI'),
      'minutes', floor(extract(epoch from now() - w.created_at) / 60)::int, 'self', w.added_by is null)
    order by array_position(array['called', 'waiting'], w.status) nulls last, w.closed_at desc nulls last, w.created_at, w.id), '[]'::jsonb)
  from public.waitlist_entries w
  where w.establishment_id = est and w.created_at > now() - interval '1 day' and private.has_role(est, 'owner', 'manager', 'cashier', 'waiter')
$$;

create function public.waitlist_add(est uuid, guest text, phone text, party integer) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_role(est, 'owner', 'manager', 'cashier', 'waiter') then return 'forbidden'; end if;
  perform private.forget_old_entries(est);
  insert into public.waitlist_entries (establishment_id, name, whatsapp, party_size, added_by) values (est, btrim(guest), phone, party, private.uid());
  return 'ok';
end $$;

-- 'call' chama e reserva a menor mesa livre que serve (ou a escolhida), 'seat' senta, 'cancel' tira da fila.
create function public.waitlist_step(entry uuid, step text, target uuid default null) returns text
language plpgsql security definer set search_path = '' as $$
declare w public.waitlist_entries; est uuid; chosen uuid := target;
begin
  select e.establishment_id into est from public.waitlist_entries e where e.id = entry;
  if est is null or not private.has_role(est, 'owner', 'manager', 'cashier', 'waiter') then return 'forbidden'; end if;
  perform private.lock_floor(est);
  select * into w from public.waitlist_entries e where e.id = entry;
  if w.id is null or w.status not in ('waiting', 'called') then return 'stale'; end if;
  if step = 'call' then
    if w.status = 'called' and w.spot_id is not null then return 'stale'; end if;
    if target is null then
      select p.id into chosen from public.spots p where p.establishment_id = est and p.seats >= w.party_size and private.is_free(p.id)
        order by p.seats, length(p.label), p.label limit 1;
    elsif not exists (select 1 from public.spots p where p.id = target and p.establishment_id = est) or not private.is_free(target) then
      return 'stale';
    end if;
    if chosen is null then
      update public.waitlist_entries set status = 'called', called_at = now() where id = entry;
    else
      perform private.give_spot(entry, chosen);
    end if;
  elsif step = 'seat' then
    if w.status = 'called' and w.spot_id is not null then perform private.occupy_spot(w.spot_id); end if;
    update public.waitlist_entries set status = 'seated', closed_at = now() where id = entry;
  elsif step = 'cancel' then
    perform private.leave_queue(entry);
  else
    return 'bad';
  end if;
  return 'ok';
end $$;

-- Sai da fila e devolve a mesa que estava guardada, que já vai para o próximo.
create function private.leave_queue(entry uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare w public.waitlist_entries;
begin
  update public.waitlist_entries set status = 'cancelled', closed_at = now() where id = entry and status in ('waiting', 'called') returning * into w;
  if w.spot_id is not null then
    update public.spots set hold = null, hold_since = null where id = w.spot_id and hold = 'reserved';
    perform private.offer_spot(w.spot_id);
  end if;
end $$;

-- Lado do cliente, pelo QR da espera. `key` repete o mesmo envio sem entrar duas vezes na fila.
create function private.queue_join(code text, key uuid, hash text, guest text, phone text, party integer) returns text
language plpgsql security definer set search_path = '' as $$
declare est uuid;
begin
  select e.id into est from public.establishments e where e.queue_code = code and e.status = 'active';
  if est is null then return 'gone'; end if;
  perform private.lock_floor(est);
  update public.waitlist_entries set token_hash = hash where establishment_id = est and request_key = key;
  if found then return 'ok'; end if;
  perform private.forget_old_entries(est);
  -- Freio: o endereço é público. A equipe continua podendo incluir pessoas à mão.
  if (select count(*) from public.waitlist_entries e where e.establishment_id = est and e.added_by is null and e.created_at > now() - interval '10 minutes') >= 30 then
    return 'busy';
  end if;
  insert into public.waitlist_entries (establishment_id, name, whatsapp, party_size, token_hash, request_key) values (est, btrim(guest), phone, party, hash, key);
  return 'ok';
end $$;

create function private.queue_view(code text, hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('about', private.about(e.id), 'entry', (
    select jsonb_build_object('id', w.id, 'name', w.name, 'party', w.party_size, 'status', w.status, 'spot', w.spot_name,
      'ahead', (select count(*) from public.waitlist_entries o where o.establishment_id = e.id and o.status = 'waiting' and (o.created_at, o.id) < (w.created_at, w.id)))
    from public.waitlist_entries w where w.establishment_id = e.id and w.token_hash = hash))
  from public.establishments e where e.queue_code = code and e.status = 'active'
$$;

create function private.queue_leave(code text, hash text) returns void
language plpgsql security definer set search_path = '' as $$
declare entry uuid; est uuid;
begin
  select w.id, w.establishment_id into entry, est from public.waitlist_entries w join public.establishments e on e.id = w.establishment_id
    where e.queue_code = code and w.token_hash = hash;
  if entry is null then return; end if;
  perform private.lock_floor(est);
  perform private.leave_queue(entry);
end $$;

create or replace function private.identify_customer(hash text, name text, whatsapp text) returns text
language plpgsql security definer set search_path = '' as $$
declare v record;
begin
  select * into v from private.session_of(hash);
  if not found then return 'session'; end if;
  update public.customer_sessions set customer_name = name, customer_whatsapp = whatsapp where id = v.session_id;
  -- Quem se identificou está sentado: a mesa fica ocupada sem ninguém da equipe tocar em nada.
  perform private.lock_floor(v.establishment_id);
  perform private.occupy_spot(v.spot_id);
  return 'ok';
end $$;

create or replace function private.customer_view(hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'sessionId', v.session_id, 'spotId', v.spot_id, 'establishment', v.establishment_name, 'spot', v.spot_name,
    'identified', (select c.customer_name is not null and c.customer_whatsapp is not null from public.customer_sessions c where c.id = v.session_id),
    'open', private.is_open(v.establishment_id), 'opens', private.next_opening(v.establishment_id),
    'about', private.about(v.establishment_id),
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

create or replace function private.place_order(hash text, key uuid, items jsonb, order_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v record; item jsonb; product public.products; chosen jsonb; wanted uuid[]; qty integer;
  extra integer; total integer := 0; new_id uuid; new_number integer; point text;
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
  returning id into new_id;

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
  return jsonb_build_object('number', new_number);
exception
  -- O bloco inteiro volta atrás: não sobra pedido pela metade nem número pulado.
  when sqlstate 'PO001' then return jsonb_build_object('error', 'unavailable_item');
  when sqlstate 'PO003' then return jsonb_build_object('error', 'doneness');
  when invalid_text_representation or numeric_value_out_of_range then return jsonb_build_object('error', 'invalid');
end $$;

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
        from public.waitlist_entries w where money and w.establishment_id = est), '')),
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
      ) a), '[]'::jsonb));
end $$;

revoke execute on function private.manages(uuid, public.member_role), private.audit_profile(), public.pix_key(uuid), private.about(uuid), private.image(uuid),
  private.lock_floor(uuid), private.is_free(uuid), private.give_spot(uuid, uuid), private.offer_spot(uuid), private.occupy_spot(uuid),
  public.hold_spot(uuid, text, text), private.tab_closed(), public.floor_map(uuid), private.forget_old_entries(uuid), public.waitlist(uuid),
  public.waitlist_add(uuid, text, text, integer), public.waitlist_step(uuid, text, uuid), private.leave_queue(uuid),
  private.queue_join(text, uuid, text, text, text, integer), private.queue_view(text, text), private.queue_leave(text, text) from public;
grant execute on function private.manages(uuid, public.member_role), public.pix_key(uuid), public.hold_spot(uuid, text, text), public.floor_map(uuid),
  public.waitlist(uuid), public.waitlist_add(uuid, text, text, integer), public.waitlist_step(uuid, text, uuid) to app_user;
grant execute on function private.image(uuid), private.queue_join(text, uuid, text, text, text, integer), private.queue_view(text, text),
  private.queue_leave(text, text) to app_server;
