-- Estoque com baixa automática e relatórios de vendas, lucratividade e garçons.
-- Só acrescenta: a versão anterior do app continua funcionando depois desta migração.

-- `stock` nulo: insumo não controlado. Nele não há baixa nem aviso.
alter table public.ingredients
  add column stock numeric(14, 3),
  add column min_stock numeric(12, 3) not null default 0 check (min_stock between 0 and 1000000),
  add column expires_on date;
grant update (min_stock, expires_on) on public.ingredients to app_user;

-- Quem cadastra não escreve o saldo direto: ele só muda por um lançamento, que fica no histórico.
revoke insert on public.ingredients from app_user;
grant insert (establishment_id, name, unit, cost_cents, min_stock, expires_on) on public.ingredients to app_user;

create table public.stock_moves (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  ingredient_id uuid not null,
  kind text not null check (kind in ('purchase', 'loss', 'count', 'sale', 'return')),
  -- Com sinal: o que entrou é positivo, o que saiu é negativo.
  quantity numeric(14, 3) not null check (quantity <> 0),
  order_id uuid references public.orders (id) on delete cascade,
  request_key uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  check ((kind in ('sale', 'return')) = (order_id is not null)),
  foreign key (ingredient_id, establishment_id) references public.ingredients (id, establishment_id) on delete cascade
);
create index stock_moves_ingredient on public.stock_moves (ingredient_id, created_at desc);
create index stock_moves_order on public.stock_moves (order_id) where order_id is not null;
create unique index stock_moves_key on public.stock_moves (ingredient_id, request_key) where request_key is not null;

-- O item lembra de qual produto veio. Some junto com o produto; nome e preço vendidos continuam.
alter table public.order_items add column product_id uuid references public.products (id) on delete set null;
create index order_items_product on public.order_items (product_id);
update public.order_items i set product_id = p.id from (
  select (array_agg(x.id))[1] as id, x.establishment_id, x.name from public.products x group by x.establishment_id, x.name having count(*) = 1) p
where p.establishment_id = i.establishment_id and p.name = i.product_name;

-- Custo do prato na hora da venda. Fora de `order_items`, que a equipe inteira lê.
create table public.order_item_costs (
  item_id uuid primary key references public.order_items (id) on delete cascade,
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  unit_cents numeric(14, 2) not null
);

do $$
declare t text;
begin
  foreach t in array array['stock_moves', 'order_item_costs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public', t);
    execute format('create policy owner_functions on public.%I to %I using (true) with check (true)', t, current_user);
  end loop;
end $$;
grant select on public.stock_moves to app_user;
create policy stock_moves_managers on public.stock_moves for select to app_user
  using (private.role_in(establishment_id) in ('owner', 'manager'));

create function private.product_cost(target uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select sum(coalesce(c.amount_cents, c.quantity * i.cost_cents))
  from public.product_costs c left join public.ingredients i on i.id = c.ingredient_id where c.product_id = target
$$;

create function private.item_cost() returns trigger
language plpgsql security definer set search_path = '' as $$
declare cost numeric := private.product_cost(new.product_id);
begin
  if cost is not null then
    insert into public.order_item_costs (item_id, establishment_id, unit_cents) values (new.id, new.establishment_id, cost);
  end if;
  return null;
end $$;
create trigger item_cost after insert on public.order_items for each row execute function private.item_cost();

-- Igual à anterior, mais o produto de cada item.
create or replace function private.fill_order(target uuid, est uuid, items jsonb) returns integer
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
    insert into public.order_items (establishment_id, order_id, product_id, product_name, station, unit_price_cents, quantity, options, doneness)
    values (est, target, product.id, product.name, product.station, product.price_cents + extra, qty, chosen, point);
    total := total + (product.price_cents + extra) * qty;
  end loop;
  update public.orders set total_cents = total where id = target;
  return total;
end $$;

-- A baixa acontece quando o pedido entra em preparo, uma vez só, e volta se ele for cancelado ou
-- devolvido para confirmação. Roda no fim da transação: é sempre a última trava, então dois
-- pedidos com os mesmos insumos nunca se travam um ao outro.
create function private.order_stock() returns trigger
language plpgsql security definer set search_path = '' as $$
declare o public.orders; used boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended(new.establishment_id::text, 13));
  select * into o from public.orders x where x.id = new.id;
  used := exists (select 1 from public.stock_moves m where m.order_id = new.id group by m.ingredient_id having sum(m.quantity) <> 0);

  if o.status in ('pending', 'cancelled') and used then
    with back as (
      insert into public.stock_moves (establishment_id, ingredient_id, kind, quantity, order_id)
      select o.establishment_id, m.ingredient_id, 'return', -sum(m.quantity), o.id
      from public.stock_moves m where m.order_id = o.id group by m.ingredient_id having sum(m.quantity) <> 0
      returning ingredient_id, quantity)
    update public.ingredients i set stock = i.stock + back.quantity from back where i.id = back.ingredient_id;
  elsif o.status not in ('pending', 'cancelled') and not used then
    with gone as (
      insert into public.stock_moves (establishment_id, ingredient_id, kind, quantity, order_id)
      select o.establishment_id, c.ingredient_id, 'sale', -sum(c.quantity * i.quantity), o.id
      from public.order_items i
      join public.product_costs c on c.product_id = i.product_id
      join public.ingredients g on g.id = c.ingredient_id and g.stock is not null
      where i.order_id = o.id group by c.ingredient_id
      returning ingredient_id, quantity)
    update public.ingredients i set stock = i.stock + gone.quantity from gone where i.id = gone.ingredient_id;
  end if;
  return null;
end $$;
create constraint trigger order_stock_new after insert on public.orders
  deferrable initially deferred for each row when (new.status <> 'pending') execute function private.order_stock();
create constraint trigger order_stock after update of status on public.orders
  deferrable initially deferred for each row when (old.status is distinct from new.status) execute function private.order_stock();

-- Compra, perda ou contagem. Repetir o mesmo envio não lança de novo.
create function public.move_stock(target uuid, move_kind text, amount numeric, key uuid, unit_cost numeric default null) returns text
language plpgsql security definer set search_path = '' as $$
declare i public.ingredients; change numeric;
begin
  select * into i from public.ingredients x where x.id = target;
  if i.id is null or not private.has_role(i.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  if key is null or amount is null or amount <> round(amount, 3) or amount > 1000000 or amount < 0
    or (move_kind in ('purchase', 'loss') and amount = 0) or move_kind is null or move_kind not in ('purchase', 'loss', 'count')
    or (unit_cost is not null and (move_kind <> 'purchase' or unit_cost not between 0 and 10000000)) then return 'bad'; end if;
  perform pg_advisory_xact_lock(hashtextextended(i.establishment_id::text, 13));
  if exists (select 1 from public.stock_moves m where m.ingredient_id = target and m.request_key = key) then return 'ok'; end if;
  select * into i from public.ingredients x where x.id = target for update;
  if move_kind = 'loss' and i.stock is null then return 'bad'; end if;

  change := case move_kind when 'purchase' then amount when 'loss' then -amount else amount - coalesce(i.stock, 0) end;
  if change <> 0 then
    insert into public.stock_moves (establishment_id, ingredient_id, kind, quantity, request_key, created_by)
    values (i.establishment_id, target, move_kind, change, key, private.uid());
  end if;
  update public.ingredients x set stock = coalesce(x.stock, 0) + change, cost_cents = coalesce(unit_cost, x.cost_cents) where x.id = target;
  return 'ok';
end $$;

-- Vendas de um período, pelo dia do pedido na Bahia. Receita é só o que foi vendido: sem taxa de
-- serviço e sem taxa de entrega. null para quem não é dono nem gerente, ou período inválido.
create function public.sales_report(est uuid, from_day date, to_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare since timestamptz := from_day::timestamp at time zone 'America/Bahia'; until timestamptz := (to_day + 1)::timestamp at time zone 'America/Bahia';
begin
  if not private.has_role(est, 'owner', 'manager') or since is null or until is null or to_day < from_day or to_day - from_day > 366 then return null; end if;
  return (
    with sold as materialized (
      select o.id, o.tab_id, o.total_cents, o.created_at, (o.created_at at time zone 'America/Bahia')::date as day, o.approved_by
      from public.orders o where o.establishment_id = est and o.status <> 'cancelled' and o.created_at >= since and o.created_at < until),
    lines as materialized (
      select s.id as order_id, s.day, i.product_id, coalesce(p.name, i.product_name) as name, c.name as category, i.quantity,
        i.quantity * i.unit_price_cents as revenue,
        -- Vendido antes de lançar o custo: vale o custo de hoje.
        i.quantity * coalesce(x.unit_cents, private.product_cost(i.product_id)) as cost
      from sold s join public.order_items i on i.order_id = s.id
      left join public.products p on p.id = i.product_id left join public.categories c on c.id = p.category_id
      left join public.order_item_costs x on x.item_id = i.id),
    by_product as (
      select l.product_id, l.name, sum(l.quantity)::integer as quantity, sum(l.revenue)::bigint as revenue, round(coalesce(sum(l.cost), 0))::bigint as cost,
        bool_and(l.cost is not null) as complete, (select t.cmv_percent from public.product_targets t where t.product_id = l.product_id) as target
      from lines l group by l.product_id, l.name),
    -- A taxa da comanda é uma só; cada pedido leva a sua parte, sem perder centavo no arredondamento.
    fees as (
      select o.id, t.status = 'closed' as received,
        round(sum(o.total_cents) over w * coalesce(t.service_percent, e.service_percent) / 100.0)
          - round((sum(o.total_cents) over w - o.total_cents) * coalesce(t.service_percent, e.service_percent) / 100.0) as cents
      from public.orders o join public.tabs t on t.id = o.tab_id join public.establishments e on e.id = est
      where o.tab_id in (select s.tab_id from sold s) and o.status <> 'cancelled' and not t.service_waived
      window w as (partition by o.tab_id order by o.number)),
    served as (
      -- Quem confirmou, se for do salão; senão, quem entregou na mesa.
      select s.id, s.total_cents, coalesce(
        (select s.approved_by where not exists (select 1 from public.memberships m where m.user_id = s.approved_by and m.establishment_id = est
          and m.role in ('kitchen', 'bar', 'cashier', 'courier'))),
        (select i.delivered_by from public.order_items i where i.order_id = s.id and i.delivered_by is not null and not exists (
          select 1 from public.memberships m where m.user_id = i.delivered_by and m.establishment_id = est and m.role in ('kitchen', 'bar', 'cashier', 'courier'))
          order by i.delivered_at limit 1)) as waiter
      from sold s where not exists (select 1 from public.deliveries d where d.order_id = s.id)),
    by_waiter as (
      select v.waiter, (select f.username from public.profiles f where f.user_id = v.waiter) as name, count(*)::integer as orders, sum(v.total_cents)::bigint as cents,
        coalesce(sum(f.cents), 0)::bigint as expected, coalesce(sum(f.cents) filter (where f.received), 0)::bigint as received
      from served v left join fees f on f.id = v.id group by v.waiter)
    select jsonb_build_object(
      'orders', (select count(*) from sold),
      'days', (select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'orders', d.orders, 'revenue', d.revenue, 'cost', d.cost) order by d.day), '[]'::jsonb) from (
        select l.day, count(distinct l.order_id) as orders, sum(l.revenue)::bigint as revenue, round(coalesce(sum(l.cost), 0))::bigint as cost from lines l group by l.day) d),
      'categories', (select coalesce(jsonb_agg(jsonb_build_object('name', c.name, 'revenue', c.revenue, 'cost', c.cost) order by c.revenue desc, c.name), '[]'::jsonb) from (
        select coalesce(l.category, 'Fora do cardápio') as name, sum(l.revenue)::bigint as revenue, round(coalesce(sum(l.cost), 0))::bigint as cost from lines l group by 1) c),
      'products', (select coalesce(jsonb_agg(jsonb_build_object('id', p.product_id, 'name', p.name, 'quantity', p.quantity, 'revenue', p.revenue,
        'cost', p.cost, 'complete', p.complete, 'target', p.target) order by p.revenue - p.cost desc, p.name), '[]'::jsonb) from by_product p),
      -- Recebido no período, pela hora do pagamento. Aqui entram as taxas.
      'payments', (select coalesce(jsonb_agg(jsonb_build_object('method', y.method, 'cents', y.cents) order by y.cents desc), '[]'::jsonb) from (
        select case when x.charge_id is not null then 'online_' || x.method else coalesce(x.card_kind, x.method) end as method, sum(x.amount_cents)::bigint as cents
        from public.payments x where x.establishment_id = est and x.voided_at is null and x.created_at >= since and x.created_at < until group by 1) y),
      'waiters', (select coalesce(jsonb_agg(jsonb_build_object('name', w.name, 'orders', w.orders, 'cents', w.cents, 'expected', w.expected, 'received', w.received)
        order by w.name is null, w.orders desc, w.cents desc, w.name), '[]'::jsonb) from by_waiter w)));
end $$;

revoke execute on function private.product_cost(uuid), private.item_cost(), private.order_stock(),
  public.move_stock(uuid, text, numeric, uuid, numeric), public.sales_report(uuid, date, date) from public;
grant execute on function public.move_stock(uuid, text, numeric, uuid, numeric), public.sales_report(uuid, date, date) to app_user;
