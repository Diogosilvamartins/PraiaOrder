-- Fase 5: comissão dos garçons e mensalidade dos estabelecimentos, marcada à mão pela plataforma.
-- Só acrescenta: a versão anterior do app continua funcionando depois desta migração.
alter table public.establishments add column commission_percent numeric(4, 1) not null default 0 check (commission_percent between 0 and 100);
-- Fora da lista do gerente em limit_manager_settings: só o dono muda.
grant update (commission_percent) on public.establishments to app_user;

-- Quem atendeu cada pedido do salão no período, com o consumo, o que já foi pago e a taxa de serviço.
create function private.served(est uuid, since timestamptz, until timestamptz)
returns table (waiter uuid, name text, waiter_role public.member_role, orders integer, cents bigint, paid bigint, expected bigint, received bigint)
language sql stable security definer set search_path = '' as $$
  with sold as materialized (
    select o.id, o.tab_id, o.total_cents, o.approved_by from public.orders o
    where o.establishment_id = est and o.status <> 'cancelled' and o.created_at >= since and o.created_at < until),
  -- A taxa da comanda é uma só; cada pedido leva a sua parte, sem perder centavo no arredondamento.
  fees as (
    select o.id,
      round(sum(o.total_cents) over w * coalesce(t.service_percent, e.service_percent) / 100.0)
        - round((sum(o.total_cents) over w - o.total_cents) * coalesce(t.service_percent, e.service_percent) / 100.0) as cents
    from public.orders o join public.tabs t on t.id = o.tab_id join public.establishments e on e.id = est
    where o.tab_id in (select s.tab_id from sold s) and o.status <> 'cancelled' and not t.service_waived
    window w as (partition by o.tab_id order by o.number)),
  served as (
    -- Quem confirmou, se for do salão; senão, quem entregou na mesa.
    select s.id, s.total_cents, coalesce((select t.status = 'closed' from public.tabs t where t.id = s.tab_id), false) as closed, coalesce(
      (select s.approved_by where not exists (select 1 from public.memberships m where m.user_id = s.approved_by and m.establishment_id = est
        and m.role in ('kitchen', 'bar', 'cashier', 'courier'))),
      (select i.delivered_by from public.order_items i where i.order_id = s.id and i.delivered_by is not null and not exists (
        select 1 from public.memberships m where m.user_id = i.delivered_by and m.establishment_id = est and m.role in ('kitchen', 'bar', 'cashier', 'courier'))
        order by i.delivered_at limit 1)) as waiter
    from sold s where not exists (select 1 from public.deliveries d where d.order_id = s.id))
  select v.waiter, (select f.username from public.profiles f where f.user_id = v.waiter),
    (select m.role from public.memberships m where m.user_id = v.waiter and m.establishment_id = est),
    count(*)::integer, sum(v.total_cents)::bigint, coalesce(sum(v.total_cents) filter (where v.closed), 0)::bigint,
    coalesce(sum(f.cents), 0)::bigint, coalesce(sum(f.cents) filter (where v.closed), 0)::bigint
  from served v left join fees f on f.id = v.id group by v.waiter
$$;
revoke execute on function private.served(uuid, timestamptz, timestamptz) from public;

create or replace function public.sales_report(est uuid, from_day date, to_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare since timestamptz := from_day::timestamp at time zone 'America/Bahia'; until timestamptz := (to_day + 1)::timestamp at time zone 'America/Bahia';
  rate numeric := (select e.commission_percent from public.establishments e where e.id = est);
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
      from lines l group by l.product_id, l.name)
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
      'commissionPercent', rate,
      -- A comissão é só do garçom, sobre o que ele atendeu em comandas já pagas, pela porcentagem de hoje.
      'waiters', (select coalesce(jsonb_agg(jsonb_build_object('name', w.name, 'orders', w.orders, 'cents', w.cents, 'expected', w.expected, 'received', w.received,
          'commission', case when w.waiter_role = 'waiter' then round(w.paid * rate / 100.0)::bigint else 0 end)
        order by w.name is null, w.orders desc, w.cents desc, w.name), '[]'::jsonb) from private.served(est, since, until) w)));
end $$;

-- O garçom vê só o que é dele.
create function public.my_commission(est uuid, from_day date, to_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare since timestamptz := from_day::timestamp at time zone 'America/Bahia'; until timestamptz := (to_day + 1)::timestamp at time zone 'America/Bahia';
  rate numeric := (select e.commission_percent from public.establishments e where e.id = est);
begin
  if private.role_in(est) is distinct from 'waiter' or since is null or until is null or to_day < from_day or to_day - from_day > 366 then return null; end if;
  return (select jsonb_build_object('percent', rate, 'orders', coalesce(max(w.orders), 0), 'cents', coalesce(max(w.cents), 0),
      'commission', coalesce(max(round(w.paid * rate / 100.0)), 0)::bigint, 'pending', coalesce(max(round((w.cents - w.paid) * rate / 100.0)), 0)::bigint,
      'fee', coalesce(max(w.received), 0))
    from private.served(est, since, until) w where w.waiter = private.uid());
end $$;
revoke execute on function public.my_commission(uuid, date, date) from public;
grant execute on function public.my_commission(uuid, date, date) to app_user;

-- Mensalidade: quantos meses foram pagos desde o primeiro registro. Assim desfazer volta exatamente à data anterior.
create table public.billing (
  establishment_id uuid primary key references public.establishments (id) on delete cascade,
  since date not null,
  months integer not null check (months between 1 and 1200),
  paid_until date not null generated always as ((since + make_interval(months => months))::date) stored
);
revoke all on public.billing from public;
alter table public.billing enable row level security;
alter table public.billing force row level security;
do $$ begin execute format('create policy owner_functions on public.billing to %I using (true) with check (true)', current_user); end $$;
grant select on public.billing to app_user;
create policy billing_select on public.billing for select to app_user using (private.is_platform_admin());

-- `change` é +1 (mês pago) ou -1 (desfazer).
create function public.mark_fee(est uuid, change integer) returns text
language plpgsql security definer set search_path = '' as $$
declare total integer;
begin
  if not private.is_platform_admin() then raise insufficient_privilege; end if;
  if change is null or change not in (1, -1) then return 'bad'; end if;
  perform 1 from public.establishments e where e.id = est for update;
  if not found then return 'bad'; end if;
  select b.months into total from public.billing b where b.establishment_id = est;
  if total is null then
    if change < 0 then return 'bad'; end if;
    insert into public.billing (establishment_id, since, months) values (est, (now() at time zone 'America/Bahia')::date, 1);
  elsif total + change = 0 then
    delete from public.billing b where b.establishment_id = est;
  else
    update public.billing b set months = total + change where b.establishment_id = est;
  end if;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (est, private.uid(), 'billing.marked', jsonb_build_object('change', change));
  return 'ok';
end $$;
revoke execute on function public.mark_fee(uuid, integer) from public;
grant execute on function public.mark_fee(uuid, integer) to app_user;
