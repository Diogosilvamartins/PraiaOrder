-- PDV com caixa, foto do produto, custos e precificação (uso interno).
-- Só acrescenta: a versão anterior do app continua funcionando depois desta migração.

-- Foto do produto, já reduzida no aparelho. Trocar cria outro id, como na logo e na capa.
create table public.product_images (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  product_id uuid not null unique,
  data bytea not null check (octet_length(data) between 1 and 600000 and substring(data from 1 for 3) = '\xffd8ff'),
  foreign key (product_id, establishment_id) references public.products (id, establishment_id) on delete cascade
);

-- Custos: só dono e gerente. Ficam fora de `products`, que a equipe inteira lê.
create table public.ingredients (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  unit text not null check (unit in ('kg', 'g', 'l', 'ml', 'un')),
  -- Centavos por unidade, com fração: um grama pode custar R$ 0,0450.
  cost_cents numeric(12, 2) not null check (cost_cents between 0 and 10000000),
  created_at timestamptz not null default now(),
  unique (id, establishment_id)
);
create unique index ingredients_name on public.ingredients (establishment_id, lower(btrim(name)));

create table public.product_costs (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  product_id uuid not null,
  ingredient_id uuid,
  quantity numeric(10, 3),
  -- Custo avulso, como embalagem: nome e valor, sem insumo cadastrado.
  name text check (char_length(btrim(name)) between 1 and 60),
  amount_cents integer,
  position integer not null default 0,
  check ((ingredient_id is not null and quantity > 0 and quantity <= 100000 and name is null and amount_cents is null)
    or (ingredient_id is null and quantity is null and name is not null and amount_cents is not null and amount_cents between 1 and 1000000)),
  unique (product_id, ingredient_id),
  foreign key (product_id, establishment_id) references public.products (id, establishment_id) on delete cascade,
  -- Sem cascata: insumo usado em um prato não some calado e muda o custo dele.
  foreign key (ingredient_id, establishment_id) references public.ingredients (id, establishment_id)
);

create table public.product_targets (
  product_id uuid primary key,
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  cmv_percent integer not null check (cmv_percent between 1 and 100),
  foreign key (product_id, establishment_id) references public.products (id, establishment_id) on delete cascade
);

-- Caixa: um aberto por vez em cada estabelecimento.
create table public.cash_sessions (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id),
  opened_at timestamptz not null default now(),
  opened_by uuid not null,
  opening_cents integer not null check (opening_cents between 0 and 10000000),
  closed_at timestamptz,
  closed_by uuid,
  -- Congelado no fechamento: desfazer um recebimento depois não reescreve o que foi conferido.
  expected_cents integer,
  counted_cents integer check (counted_cents between 0 and 100000000),
  note text not null default '' check (char_length(note) <= 200),
  unique (id, establishment_id)
);
create unique index cash_sessions_open on public.cash_sessions (establishment_id) where closed_at is null;
create index cash_sessions_recent on public.cash_sessions (establishment_id, opened_at desc);

create table public.cash_movements (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id),
  session_id uuid not null,
  kind text not null check (kind in ('withdrawal', 'deposit')),
  amount_cents integer not null check (amount_cents between 1 and 10000000),
  note text not null default '' check (char_length(note) <= 100),
  request_key uuid not null,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  unique (session_id, request_key),
  foreign key (session_id, establishment_id) references public.cash_sessions (id, establishment_id)
);

do $$
declare t text;
begin
  foreach t in array array['product_images', 'ingredients', 'product_costs', 'product_targets', 'cash_sessions', 'cash_movements'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public', t);
    execute format('create policy owner_functions on public.%I to %I using (true) with check (true)', t, current_user);
  end loop;
  foreach t in array array['ingredients', 'product_costs', 'product_targets'] loop
    execute format('grant select, insert, delete on public.%I to app_user', t);
    execute format('create policy %I on public.%I to app_user using (private.role_in(establishment_id) in (''owner'', ''manager'')) with check (private.role_in(establishment_id) in (''owner'', ''manager''))', t || '_managers', t);
  end loop;
end $$;
grant update (name, unit, cost_cents) on public.ingredients to app_user;

-- A equipe sabe qual é a foto; os bytes só saem por private.image.
grant select (id, establishment_id, product_id), insert (establishment_id, product_id, data), delete on public.product_images to app_user;
create policy product_images_select on public.product_images for select to app_user using (private.role_in(establishment_id) is not null);
create policy product_images_insert on public.product_images for insert to app_user with check (private.role_in(establishment_id) in ('owner', 'manager'));
create policy product_images_delete on public.product_images for delete to app_user using (private.role_in(establishment_id) in ('owner', 'manager'));

create or replace function private.image(image uuid) returns bytea
language sql stable security definer set search_path = '' as $$
  select i.data from (
    select x.establishment_id, x.data from public.establishment_images x where x.id = image
    union all
    select x.establishment_id, x.data from public.product_images x where x.id = image) i
  join public.establishments e on e.id = i.establishment_id and e.status = 'active'
$$;

-- Pedido feito pela equipe no PDV. A repetição do mesmo envio devolve o mesmo pedido.
alter table public.orders add column created_by uuid;
create unique index orders_staff_key on public.orders (establishment_id, idempotency_key) where created_by is not null;

-- Crédito e débito separados, para conferir com a maquininha. Vazio quando ninguém informou.
alter table public.payments
  add column card_kind text check (card_kind in ('credit', 'debit')),
  add column cash_session_id uuid references public.cash_sessions (id),
  add constraint payments_card_kind check (card_kind is null or method = 'card');
create index payments_cash_session on public.payments (cash_session_id);

-- Todo recebimento entra no caixa que estiver aberto. A trava espera um fechamento em andamento:
-- o recebimento fica antes ou depois dele, nunca no meio.
create function private.assign_cash() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select c.id into new.cash_session_id from public.cash_sessions c
    where c.establishment_id = new.establishment_id and c.closed_at is null for share;
  return new;
end $$;
create trigger assign_cash before insert on public.payments for each row execute function private.assign_cash();

create function private.cash_totals(target uuid)
returns table (cash integer, pix integer, credit integer, debit integer, card integer, deposits integer, withdrawals integer, expected integer)
language sql stable security definer set search_path = '' as $$
  select p.cash, p.pix, p.credit, p.debit, p.card, m.deposits, m.withdrawals, c.opening_cents + p.cash + m.deposits - m.withdrawals
  from public.cash_sessions c
  cross join lateral (select
      coalesce(sum(x.amount_cents) filter (where x.method = 'cash'), 0)::integer as cash,
      coalesce(sum(x.amount_cents) filter (where x.method = 'pix'), 0)::integer as pix,
      coalesce(sum(x.amount_cents) filter (where x.card_kind = 'credit'), 0)::integer as credit,
      coalesce(sum(x.amount_cents) filter (where x.card_kind = 'debit'), 0)::integer as debit,
      coalesce(sum(x.amount_cents) filter (where x.method = 'card' and x.card_kind is null), 0)::integer as card
    from public.payments x where x.cash_session_id = c.id and x.voided_at is null) p
  cross join lateral (select
      coalesce(sum(x.amount_cents) filter (where x.kind = 'deposit'), 0)::integer as deposits,
      coalesce(sum(x.amount_cents) filter (where x.kind = 'withdrawal'), 0)::integer as withdrawals
    from public.cash_movements x where x.session_id = c.id) m
  where c.id = target
$$;

-- Trava o caixa, se ele estiver aberto e o usuário puder mexer nele.
create function private.lock_cash(target uuid) returns public.cash_sessions
language plpgsql security definer set search_path = '' as $$
declare c public.cash_sessions;
begin
  select * into c from public.cash_sessions where id = target;
  if found and private.has_role(c.establishment_id, 'owner', 'manager', 'cashier') then
    select * into c from public.cash_sessions where id = target for update;
    return c;
  end if;
  return null;
end $$;

-- Respostas do caixa: 'ok', 'stale' (alguém abriu ou fechou antes), 'forbidden' ou 'bad'.
create function public.open_cash(est uuid, cents integer) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_role(est, 'owner', 'manager', 'cashier') then return 'forbidden'; end if;
  insert into public.cash_sessions (establishment_id, opened_by, opening_cents) values (est, private.uid(), cents)
    on conflict (establishment_id) where closed_at is null do nothing;
  return case when found then 'ok' else 'stale' end;
end $$;

create function public.move_cash(target uuid, move_kind text, cents integer, reason text, key uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare c public.cash_sessions := private.lock_cash(target); v record;
begin
  if c.id is null then return 'forbidden'; end if;
  if exists (select 1 from public.cash_movements m where m.session_id = target and m.request_key = key) then return 'ok'; end if;
  if c.closed_at is not null then return 'stale'; end if;
  select * into v from private.cash_totals(target);
  -- Não dá para tirar mais do que há na gaveta.
  if move_kind = 'withdrawal' and cents > v.expected then return 'bad'; end if;
  insert into public.cash_movements (establishment_id, session_id, kind, amount_cents, note, request_key, created_by)
  values (c.establishment_id, target, move_kind, cents, btrim(reason), key, private.uid());
  return 'ok';
end $$;

create function public.close_cash(target uuid, counted integer, remark text) returns text
language plpgsql security definer set search_path = '' as $$
declare c public.cash_sessions := private.lock_cash(target); v record;
begin
  if c.id is null then return 'forbidden'; end if;
  if c.closed_at is not null then return 'stale'; end if;
  select * into v from private.cash_totals(target);
  update public.cash_sessions set closed_at = now(), closed_by = private.uid(), expected_cents = v.expected,
    counted_cents = counted, note = btrim(remark) where id = target;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (c.establishment_id, private.uid(), 'cash.closed', jsonb_build_object('session_id', target, 'expected', v.expected, 'counted', counted));
  return 'ok';
end $$;

-- O caixa aberto, se houver, e os cinco últimos fechados.
create function public.cash_state(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'open', (select jsonb_build_object('id', c.id, 'opened', to_char(c.opened_at at time zone 'America/Bahia', 'DD/MM HH24:MI'),
        'by', (select f.username from public.profiles f where f.user_id = c.opened_by), 'opening', c.opening_cents,
        'cash', v.cash, 'pix', v.pix, 'credit', v.credit, 'debit', v.debit, 'card', v.card,
        'deposits', v.deposits, 'withdrawals', v.withdrawals, 'expected', v.expected,
        'movements', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'cents', m.amount_cents, 'note', m.note,
            'time', to_char(m.created_at at time zone 'America/Bahia', 'HH24:MI'),
            'by', (select f.username from public.profiles f where f.user_id = m.created_by)) order by m.created_at desc)
          from (select * from public.cash_movements x where x.session_id = c.id order by x.created_at desc limit 10) m), '[]'::jsonb))
      from public.cash_sessions c cross join lateral private.cash_totals(c.id) v where c.establishment_id = est and c.closed_at is null),
    'closed', coalesce((select jsonb_agg(jsonb_build_object('id', c.id,
        'opened', to_char(c.opened_at at time zone 'America/Bahia', 'DD/MM HH24:MI'), 'closed', to_char(c.closed_at at time zone 'America/Bahia', 'DD/MM HH24:MI'),
        'by', (select f.username from public.profiles f where f.user_id = c.closed_by),
        'expected', c.expected_cents, 'counted', c.counted_cents, 'note', c.note) order by c.closed_at desc)
      from (select * from public.cash_sessions x where x.establishment_id = est and x.closed_at is not null order by x.closed_at desc limit 5) c), '[]'::jsonb))
  where private.has_role(est, 'owner', 'manager', 'cashier')
$$;

-- Confere e grava os itens de um pedido e devolve o total. Preço nunca vem de fora.
-- Itens: [{"productId": uuid, "quantity": 1..20, "optionIds": [uuid], "doneness": texto}].
create function private.fill_order(target uuid, est uuid, items jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare item jsonb; product public.products; chosen jsonb; wanted uuid[]; qty integer; extra integer; total integer := 0; point text;
begin
  for item in select * from jsonb_array_elements(items) loop
    qty := (item->>'quantity')::integer;
    select * into product from public.products p
    where p.id = (item->>'productId')::uuid and p.establishment_id = est and p.available;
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
    values (est, target, product.name, product.station, product.price_cents + extra, qty, chosen, point);
    total := total + (product.price_cents + extra) * qty;
  end loop;
  update public.orders set total_cents = total where id = target;
  return total;
end $$;

create function private.next_order_number(est uuid) returns integer
language sql security definer set search_path = '' as $$
  insert into private.order_counters as c (establishment_id, last_number) values (est, 1)
    on conflict (establishment_id) do update set last_number = c.last_number + 1 returning last_number
$$;

-- Igual à anterior, usando as duas funções acima.
create or replace function private.place_order(hash text, key uuid, items jsonb, order_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v record; new_id uuid; new_number integer;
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

  new_number := private.next_order_number(v.establishment_id);
  insert into public.orders (establishment_id, session_id, idempotency_key, number, spot_name, total_cents, note)
  values (v.establishment_id, v.session_id, key, new_number, v.spot_name, 0, left(btrim(coalesce(order_note, '')), 200))
  returning id into new_id;
  perform private.fill_order(new_id, v.establishment_id, items);
  return jsonb_build_object('number', new_number);
exception
  -- O bloco inteiro volta atrás: não sobra pedido pela metade nem número pulado.
  when sqlstate 'PO001' then return jsonb_build_object('error', 'unavailable_item');
  when sqlstate 'PO003' then return jsonb_build_object('error', 'doneness');
  when invalid_text_representation or numeric_value_out_of_range then return jsonb_build_object('error', 'invalid');
end $$;

-- Venda no PDV. Com `target` (mesa), entra na comanda dela; sem, abre uma comanda só para esta venda, sem taxa.
-- `pay_method` nulo lança na comanda da mesa para pagar depois. `cents` é o total que a pessoa viu na tela:
-- se o preço mudou nesse meio tempo, nada é gravado. `handed` é para o que foi entregue na hora.
-- Respostas: {number, cents, closed} ou {error: 'forbidden' | 'invalid' | 'cash_closed' | 'gone' | 'unavailable_item' | 'doneness' | 'price'}.
create function public.pdv_sale(est uuid, key uuid, items jsonb, order_note text, target uuid, place text,
  pay_method text, cents integer, handed boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders; t public.tabs; v record; label text := btrim(place); percent integer;
  subtotal integer; amount integer; due integer; done boolean := false;
begin
  if not private.has_role(est, 'owner', 'manager', 'cashier') then return jsonb_build_object('error', 'forbidden'); end if;
  if key is null or jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 30
    or (pay_method is not null and pay_method not in ('cash', 'pix', 'credit', 'debit')) or (pay_method is null and target is null)
    or (target is null and (label is null or char_length(label) not between 1 and 40)) then
    return jsonb_build_object('error', 'invalid');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(key::text, 3));
  select * into o from public.orders x where x.establishment_id = est and x.idempotency_key = key and x.created_by is not null;
  if found then
    return jsonb_build_object('number', o.number, 'cents', cents, 'closed', (select x.status = 'closed' from public.tabs x where x.id = o.tab_id));
  end if;
  if pay_method is not null and not exists (select 1 from public.cash_sessions c where c.establishment_id = est and c.closed_at is null) then
    return jsonb_build_object('error', 'cash_closed');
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
  if pay_method is not null then
    select * into v from private.tab_totals(t.id);
    due := least(amount, v.total - v.paid);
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
  when invalid_text_representation or numeric_value_out_of_range then return jsonb_build_object('error', 'invalid');
end $$;

-- O cardápio à venda, igual para o cliente e para o PDV.
create function private.sale_menu(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'products', (
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'description', p.description, 'priceCents', p.price_cents, 'asksDoneness', p.asks_doneness, 'station', p.station,
        'image', (select i.id from public.product_images i where i.product_id = p.id),
        'options', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'priceCents', o.price_cents) order by o.name, o.id)
          from public.product_options o where o.product_id = p.id), '[]'::jsonb)) order by p.name, p.id)
      from public.products p where p.category_id = c.id and p.available)) order by c.created_at, c.id), '[]'::jsonb)
  from public.categories c where c.establishment_id = est
    and exists (select 1 from public.products p where p.category_id = c.id and p.available)
$$;

-- O que o PDV precisa para vender: cardápio disponível, mesas e a taxa. Sem custos.
create function public.pdv_view(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'servicePercent', e.service_percent,
    'menu', private.sale_menu(est),
    'spots', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', 'Mesa ' || p.label, 'sector', s.name,
        'status', case when t.id is not null then 'open' else coalesce(p.hold, 'free') end, 'waived', coalesce(t.service_waived, false))
        order by s.created_at, length(p.label), p.label)
      from public.spots p join public.sectors s on s.id = p.sector_id
      left join public.tabs t on t.spot_id = p.id and t.status = 'open'
      where p.establishment_id = est and p.active), '[]'::jsonb))
  from public.establishments e where e.id = est and private.has_role(est, 'owner', 'manager', 'cashier')
$$;

create or replace function private.customer_view(hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'sessionId', v.session_id, 'spotId', v.spot_id, 'establishment', v.establishment_name, 'spot', v.spot_name,
    'identified', (select c.customer_name is not null and c.customer_whatsapp is not null from public.customer_sessions c where c.id = v.session_id),
    'open', private.is_open(v.establishment_id), 'opens', private.next_opening(v.establishment_id),
    'about', private.about(v.establishment_id),
    'menu', private.sale_menu(v.establishment_id),
    'orders', coalesce((select jsonb_agg(jsonb_build_object(
        'id', o.id, 'number', o.number, 'status', o.status, 'totalCents', o.total_cents,
        'items', (select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity) order by i.product_name, i.id)
          from public.order_items i where i.order_id = o.id)) order by o.number desc)
      from public.orders o where o.session_id = v.session_id), '[]'::jsonb))
  from private.session_of(hash) v
$$;

revoke execute on function private.assign_cash(), private.cash_totals(uuid), private.lock_cash(uuid), public.open_cash(uuid, integer),
  public.move_cash(uuid, text, integer, text, uuid), public.close_cash(uuid, integer, text), public.cash_state(uuid),
  private.fill_order(uuid, uuid, jsonb), private.next_order_number(uuid), private.sale_menu(uuid), public.pdv_view(uuid),
  public.pdv_sale(uuid, uuid, jsonb, text, uuid, text, text, integer, boolean) from public;
grant execute on function public.open_cash(uuid, integer), public.move_cash(uuid, text, integer, text, uuid), public.close_cash(uuid, integer, text),
  public.cash_state(uuid), public.pdv_view(uuid), public.pdv_sale(uuid, uuid, jsonb, text, uuid, text, text, integer, boolean) to app_user;
