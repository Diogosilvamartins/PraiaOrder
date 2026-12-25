-- Fase 2: cardápio, locais com QR, sessão do cliente e pedidos.
-- A equipe usa app_user (RLS). O cliente não tem grant em tabela nenhuma: tudo passa pelas funções
-- SECURITY DEFINER do fim do arquivo, que só a conexão da aplicação executa.
-- As chaves estrangeiras levam establishment_id junto para nada apontar para outro estabelecimento.

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  created_at timestamptz not null default now(),
  unique (id, establishment_id)
);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  category_id uuid not null,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  description text not null default '' check (char_length(description) <= 300),
  price_cents integer not null check (price_cents between 0 and 1000000),
  station text not null default 'kitchen' check (station in ('kitchen', 'bar')),
  available boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, establishment_id),
  foreign key (category_id, establishment_id) references public.categories (id, establishment_id) on delete cascade
);

create table public.product_options (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  product_id uuid not null,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  price_cents integer not null check (price_cents between 0 and 1000000),
  created_at timestamptz not null default now(),
  foreign key (product_id, establishment_id) references public.products (id, establishment_id) on delete cascade
);

create table public.sectors (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  created_at timestamptz not null default now(),
  unique (id, establishment_id)
);

create table public.spots (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  sector_id uuid not null,
  kind text not null check (kind in ('umbrella', 'table')),
  label text not null check (char_length(btrim(label)) between 1 and 20),
  -- Dois UUIDs v4 sem hífen: 244 bits aleatórios, sem depender de extensão.
  qr_token text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, establishment_id),
  unique (sector_id, kind, label),
  foreign key (sector_id, establishment_id) references public.sectors (id, establishment_id) on delete cascade
);

create table public.customer_sessions (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  spot_id uuid not null references public.spots (id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '12 hours'
);
create index customer_sessions_spot on public.customer_sessions (spot_id, created_at);

create table private.order_counters (
  establishment_id uuid primary key references public.establishments (id) on delete cascade,
  last_number integer not null
);

-- O pedido guarda cópia do local e dos itens: apagar mesa ou produto não apaga o histórico.
create table public.orders (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id),
  session_id uuid references public.customer_sessions (id) on delete set null,
  idempotency_key uuid not null,
  number integer not null,
  spot_name text not null,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'preparing', 'ready', 'delivered', 'cancelled')),
  total_cents integer not null check (total_cents >= 0),
  note text not null default '' check (char_length(note) <= 200),
  created_at timestamptz not null default now(),
  unique (id, establishment_id),
  unique (session_id, idempotency_key)
);
create index orders_recent on public.orders (establishment_id, created_at desc);

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id),
  order_id uuid not null,
  product_name text not null,
  station text not null check (station in ('kitchen', 'bar')),
  unit_price_cents integer not null,
  quantity integer not null check (quantity between 1 and 20),
  options jsonb not null default '[]',
  foreign key (order_id, establishment_id) references public.orders (id, establishment_id) on delete cascade
);
create index order_items_order on public.order_items (order_id);

do $$
declare t text;
begin
  foreach t in array array['public.categories', 'public.products', 'public.product_options', 'public.sectors',
    'public.spots', 'public.customer_sessions', 'public.orders', 'public.order_items', 'private.order_counters'] loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
    execute format('revoke all on %s from public', t);
    execute format('create policy owner_functions on %s to %I using (true) with check (true)', t, current_user);
  end loop;
  -- Cardápio e locais: a equipe lê, dono e gerente alteram.
  foreach t in array array['categories', 'products', 'product_options', 'sectors', 'spots'] loop
    execute format('grant select, delete on public.%I to app_user', t);
    execute format('create policy %I on public.%I for select to app_user using (private.role_in(establishment_id) is not null)', t || '_select', t);
    execute format('create policy %I on public.%I for insert to app_user with check (private.role_in(establishment_id) in (''owner'', ''manager''))', t || '_insert', t);
    execute format('create policy %I on public.%I for update to app_user using (private.role_in(establishment_id) in (''owner'', ''manager'')) with check (private.role_in(establishment_id) in (''owner'', ''manager''))', t || '_update', t);
    execute format('create policy %I on public.%I for delete to app_user using (private.role_in(establishment_id) in (''owner'', ''manager''))', t || '_delete', t);
  end loop;
  foreach t in array array['orders', 'order_items'] loop
    execute format('grant select on public.%I to app_user', t);
    execute format('create policy %I on public.%I for select to app_user using (private.role_in(establishment_id) is not null)', t || '_select', t);
  end loop;
end $$;

-- Só as colunas que a equipe escolhe: id, estabelecimento e token não mudam depois de criados.
grant insert (establishment_id, name) on public.categories to app_user;
grant update (name) on public.categories to app_user;
grant insert (establishment_id, category_id, name, description, price_cents, station) on public.products to app_user;
grant update (category_id, name, description, price_cents, station, available) on public.products to app_user;
grant insert (establishment_id, product_id, name, price_cents) on public.product_options to app_user;
grant insert (establishment_id, name) on public.sectors to app_user;
grant update (name) on public.sectors to app_user;
grant insert (establishment_id, sector_id, kind, label) on public.spots to app_user;
grant update (active) on public.spots to app_user;

create function private.audit_price() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.price_cents <> old.price_cents then
    insert into public.audit_log (establishment_id, actor_id, action, details)
    values (new.establishment_id, private.uid(), 'product.price',
      jsonb_build_object('product_id', new.id, 'from', old.price_cents, 'to', new.price_cents));
  end if;
  return null;
end $$;
create trigger audit_price after update of price_cents on public.products
  for each row execute function private.audit_price();

-- Trocar o QR invalida o impresso antigo e derruba quem entrou por ele.
create function public.rotate_spot_qr(spot uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare est uuid;
begin
  select s.establishment_id into est from public.spots s where s.id = spot;
  if est is null or coalesce(private.role_in(est) not in ('owner', 'manager'), true) then
    return false;
  end if;
  update public.spots set qr_token = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') where id = spot;
  update public.customer_sessions set expires_at = now() where spot_id = spot and expires_at > now();
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (est, private.uid(), 'spot.qr_rotated', jsonb_build_object('spot_id', spot));
  return true;
end $$;

-- Cliente. A aplicação manda o hash do token do cookie, nunca o id da sessão.
-- Sessão que ainda vale: no prazo, local ativo e estabelecimento ativo.
create function private.session_of(hash text)
returns table (session_id uuid, establishment_id uuid, spot_id uuid, establishment_name text, spot_name text)
language sql stable security definer set search_path = '' as $$
  select c.id, c.establishment_id, p.id, e.name,
    case p.kind when 'umbrella' then 'Guarda-sol ' else 'Mesa ' end || p.label || ' (' || s.name || ')'
  from public.customer_sessions c
  join public.spots p on p.id = c.spot_id
  join public.sectors s on s.id = p.sector_id
  join public.establishments e on e.id = c.establishment_id
  where c.token_hash = hash and c.expires_at > now() and p.active and e.status = 'active'
$$;

-- Quem lê o mesmo QR de novo continua na sessão que já tinha ('kept') e não perde os pedidos.
create function private.open_customer_session(qr text, hash text, current_hash text) returns text
language plpgsql security definer set search_path = '' as $$
declare s record;
begin
  select p.id, p.establishment_id into s from public.spots p
  join public.establishments e on e.id = p.establishment_id
  where p.qr_token = qr and p.active and e.status = 'active';
  if not found then return null; end if;
  if exists (select 1 from private.session_of(current_hash) v where v.spot_id = s.id) then
    return 'kept';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(s.id::text, 0));
  -- Freio contra quem fotografa o QR e abre sessões sem parar.
  if (select count(*) from public.customer_sessions c
      where c.spot_id = s.id and c.created_at > now() - interval '1 hour') >= 60 then
    return 'busy';
  end if;
  insert into public.customer_sessions (establishment_id, spot_id, token_hash) values (s.establishment_id, s.id, hash);
  return 'new';
end $$;

create function private.customer_view(hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'sessionId', v.session_id, 'spotId', v.spot_id, 'establishment', v.establishment_name, 'spot', v.spot_name,
    'menu', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'products', (
        select jsonb_agg(jsonb_build_object(
          'id', p.id, 'name', p.name, 'description', p.description, 'priceCents', p.price_cents,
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

-- Itens: [{"productId": uuid, "quantity": 1..20, "optionIds": [uuid]}]. Preço nunca vem de fora.
create function private.place_order(hash text, key uuid, items jsonb, order_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v record; item jsonb; product public.products; chosen jsonb; wanted uuid[]; qty integer;
  extra integer; total integer := 0; new_id uuid; new_number integer;
begin
  select * into v from private.session_of(hash);
  if not found then return jsonb_build_object('error', 'session'); end if;
  -- Serializa os envios da mesma sessão: a repetição espera o primeiro e devolve o mesmo pedido.
  perform pg_advisory_xact_lock(hashtextextended(v.session_id::text, 0));
  select o.number into new_number from public.orders o where o.session_id = v.session_id and o.idempotency_key = key;
  if found then return jsonb_build_object('number', new_number); end if;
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
    insert into public.order_items (establishment_id, order_id, product_name, station, unit_price_cents, quantity, options)
    values (v.establishment_id, new_id, product.name, product.station, product.price_cents + extra, qty, chosen);
    total := total + (product.price_cents + extra) * qty;
  end loop;

  update public.orders set total_cents = total where id = new_id;
  return jsonb_build_object('number', new_number);
exception
  -- O bloco inteiro volta atrás: não sobra pedido pela metade nem número pulado.
  when sqlstate 'PO001' then return jsonb_build_object('error', 'unavailable_item');
  when invalid_text_representation or numeric_value_out_of_range then return jsonb_build_object('error', 'invalid');
end $$;

revoke execute on function public.rotate_spot_qr(uuid), private.audit_price(), private.open_customer_session(text, text, text),
  private.session_of(text), private.customer_view(text), private.place_order(text, uuid, jsonb, text) from public;
grant execute on function public.rotate_spot_qr(uuid) to app_user;
grant execute on function private.open_customer_session(text, text, text), private.customer_view(text),
  private.place_order(text, uuid, jsonb, text) to app_server;
