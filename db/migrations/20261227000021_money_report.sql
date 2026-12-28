-- Relatório financeiro separado (RF-24, RF-34, RF-35 e RF-44). `sales_report` mantém a assinatura e as chaves e
-- ganha `money`. Só leitura. Voltar o app: o bloco novo deixa de aparecer.

-- Devolvido até o fim de um dia, sem contar 2 vezes a devolução registrada à mão como feita no Mercado Pago e
-- depois confirmada por ele: a mesma conta de `private.tab_returns`, cortada na data. O devolvido de um período é a
-- diferença entre os 2 cortes, então uma confirmação posterior não muda o período anterior. Segunda ordem aprovada
-- nunca contou como recebida e fica fora.
create function private.returned_until(est uuid, day date) returns bigint
language sql stable security definer set search_path = '' as $$
  with r as (
    select x.tab_id, x.payment_id,
      coalesce(sum(x.cents) filter (where x.source = 'mercado_pago'), 0) as confirmed,
      coalesce(sum(x.cents) filter (where x.source = 'manual' and x.method = 'mercado_pago'), 0) as claimed,
      coalesce(sum(x.cents) filter (where x.source = 'manual' and x.method <> 'mercado_pago'), 0) as other
    from public.payment_returns x
    where x.establishment_id = est and x.mp_order_id is null and x.returned_on <= day and x.reverses is null
      and not exists (select 1 from public.payment_returns z where z.reverses = x.id)
    group by x.tab_id, x.payment_id)
  select coalesce(sum(r.other + case when r.payment_id is not null then greatest(r.confirmed, r.claimed)
      else greatest(0, r.claimed - (select coalesce(sum(greatest(0, y.confirmed - y.claimed)), 0) from r y
        where y.tab_id = r.tab_id and y.payment_id is not null)) end), 0)::bigint
  from r
$$;

-- O dinheiro do período, cada coisa na sua linha: nenhuma soma prejuízo com cortesia. O recebimento entra na data de
-- aprovação informada pelo Mercado Pago ou, sem ela, na do registro. Anulado não conta.
-- Quem chama já conferiu o papel.
create function private.money_report(est uuid, from_day date, to_day date) returns jsonb
language sql stable security definer set search_path = '' as $$
  with span as (
    select from_day::timestamp at time zone 'America/Bahia' as since,
      (to_day + 1)::timestamp at time zone 'America/Bahia' as until),
  gross as (
    select coalesce(sum(p.amount_cents), 0)::bigint as cents from public.payments p cross join span s
    where p.establishment_id = est and p.voided_at is null
      and coalesce(p.settled_at, p.created_at) >= s.since and coalesce(p.settled_at, p.created_at) < s.until),
  returned as (select private.returned_until(est, to_day) - private.returned_until(est, from_day - 1) as cents),
  -- Cobranças marcadas para conferir: o Mercado Pago avisou, mas o valor não está confirmado.
  unconfirmed as (
    select c.review_reason as reason from public.online_charges c cross join span s
    cross join lateral (select coalesce((select min(e.created_at) from public.charge_events e
        where e.charge_id = c.id and e.reason = c.review_reason), c.state_at, c.created_at) as at) m
    where c.establishment_id = est and c.review_reason in ('partially_refunded', 'dispute_unmatched', 'charged_back')
      and m.at >= s.since and m.at < s.until),
  -- `settled` e `reimbursed` não dizem se houve perda (NC-12): a concluída fica a conferir.
  disputes as (
    select coalesce(sum(d.cents) filter (where d.status = 'in_process'), 0)::bigint as running,
      coalesce(sum(d.cents) filter (where d.status <> 'in_process'), 0)::bigint as ended
    from public.charge_disputes d cross join span s
    where d.establishment_id = est and d.opened_at >= s.since and d.opened_at < s.until),
  excess as (
    select coalesce(sum(x.cents), 0)::bigint as cents from public.tab_excess x cross join span s
    where x.establishment_id = est and x.status = 'open' and x.created_at >= s.since and x.created_at < s.until),
  -- Cada reversão desfaz a destinação mais nova de mesmo valor na comanda.
  destined as (
    select coalesce(sum(-m.cents), 0)::bigint as cents from (
      select v.tab_id, v.cents, v.happened_on, row_number() over (partition by v.tab_id, v.cents order by v.id desc) as nth
      from public.tab_excess_moves v where v.establishment_id = est and v.kind = 'destined') m
    where m.happened_on between from_day and to_day
      and m.nth > (select count(*) from public.tab_excess_moves r
        where r.tab_id = m.tab_id and r.kind = 'destined_reverted' and r.cents = -m.cents)),
  -- O que ainda está em aberto nas pendências criadas no período.
  pending as (
    select coalesce(sum(w.pending), 0)::bigint as cents from public.tab_debts d cross join span s
    cross join lateral private.tab_totals(d.tab_id) v
    cross join lateral private.debt_split(d.tab_id, greatest(0, v.total - v.paid)) w
    where d.establishment_id = est and d.created_at >= s.since and d.created_at < s.until),
  -- Baixas pelo que ainda vale: a reversão tira o que não tinha sido recuperado.
  written as (
    select w.tab_id, w.classification, w.created_at as at, w.written_off_cents + coalesce(r.written_off_cents, 0) as cents
    from public.tab_debt_moves w left join public.tab_debt_moves r on r.reverts_move = w.id
    where w.establishment_id = est and w.kind = 'written_off'),
  -- Recuperações de pagamentos que valem; anular um deles desfaz as anteriores.
  recovered as (
    select m.tab_id, m.classification, coalesce(p.settled_at, p.created_at) as at, -m.written_off_cents as cents
    from public.tab_debt_moves m join public.payments p on p.id = m.payment_id and p.voided_at is null
    where m.establishment_id = est and m.kind = 'recovery'
      and not exists (select 1 from public.tab_debt_moves v
        where v.payment_id = m.payment_id and v.kind = 'recovery_voided' and v.id > m.id)),
  -- O líquido é o baixado no período menos o que dele já voltou até o fim do período. A recuperação consome primeiro
  -- a baixa mais antiga, e a de abril não muda março.
  by_tab as (
    select w.classification,
      coalesce(sum(w.cents) filter (where w.at >= s.since), 0) as inside,
      coalesce(sum(w.cents) filter (where w.at < s.since), 0) as earlier,
      (select coalesce(sum(x.cents), 0) from recovered x
        where x.tab_id = w.tab_id and x.classification = w.classification and x.at < s.until) as back
    from written w cross join span s where w.at < s.until
    group by w.tab_id, w.classification, s.since, s.until),
  written_off as (
    select
      coalesce(sum(t.inside) filter (where t.classification = 'prejuizo'), 0)::bigint as loss,
      coalesce(sum(t.inside) filter (where t.classification = 'cortesia'), 0)::bigint as courtesy,
      coalesce(sum(t.inside - greatest(0, least(t.inside, t.back - t.earlier))) filter (where t.classification = 'prejuizo'), 0)::bigint as loss_net,
      coalesce(sum(t.inside - greatest(0, least(t.inside, t.back - t.earlier))) filter (where t.classification = 'cortesia'), 0)::bigint as courtesy_net
    from by_tab t),
  came_back as (
    select coalesce(sum(x.cents) filter (where x.classification = 'prejuizo'), 0)::bigint as loss,
      coalesce(sum(x.cents) filter (where x.classification = 'cortesia'), 0)::bigint as courtesy
    from recovered x cross join span s where x.at >= s.since and x.at < s.until)
  select jsonb_build_object(
    'gross', g.cents, 'returned', r.cents,
    'returnedToCheck', (select count(*) from unconfirmed u where u.reason = 'partially_refunded'),
    'net', g.cents - r.cents,
    'disputed', d.running,
    'disputedToCheck', jsonb_build_object('cents', d.ended,
      'unknown', (select count(*) from unconfirmed u where u.reason <> 'partially_refunded')),
    'excess', e.cents, 'destined', z.cents, 'pending', n.cents,
    'loss', w.loss, 'courtesy', w.courtesy, 'recoveredLoss', b.loss, 'recoveredCourtesy', b.courtesy,
    'lossNet', w.loss_net, 'courtesyNet', w.courtesy_net)
  from gross g, returned r, disputes d, excess e, destined z, pending n, written_off w, came_back b
$$;
revoke execute on function private.returned_until(uuid, date), private.money_report(uuid, date, date) from public;

-- Igual à anterior (`20261226000022_commission_billing`), mais `money`.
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
        order by w.name is null, w.orders desc, w.cents desc, w.name), '[]'::jsonb) from private.served(est, since, until) w),
      'money', private.money_report(est, from_day, to_day)));
end $$;
