-- Cobranças anteriores à correção (RF-36, RF-22, RF-24 e RF-26 da SPEC pagamentos-duplicados-mercado-pago).
-- Marca de implantação e funções novas: nenhuma linha é encerrada ou apagada, e o app anterior segue funcionando.

-- Uma linha só: quando a correção chegou a este banco.
create table private.legacy_deployment (
  id boolean primary key default true check (id),
  deployed_at timestamptz not null default now()
);
insert into private.legacy_deployment default values;
alter table private.legacy_deployment enable row level security;
alter table private.legacy_deployment force row level security;
revoke all on private.legacy_deployment from public;
do $$ begin
  execute format('create policy owner_functions on private.legacy_deployment to %I using (true) with check (true)', current_user);
end $$;

-- Quando a cobrança antiga ganhou parcela. Com isto, ela segue reconhecida como legado depois de adotada.
alter table public.online_charges add column adopted_at timestamptz;

-- Encerrada antes da correção, sem número da ordem nem motivo, de até 30 dias: ainda pode ter sido paga.
-- Fica em verificação por 30 dias depois da implantação (o mesmo acompanhamento de "não cobrado"), e só com a
-- conta que a gerou conectada.
create function private.legacy_checking(c public.online_charges) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(c.status = 'ended' and c.state is null and c.mp_order_id is null
    and c.created_at < d.deployed_at and c.created_at >= d.deployed_at - interval '30 days'
    and now() < d.deployed_at + interval '30 days'
    and exists (select 1 from public.payment_accounts a
      where a.establishment_id = c.establishment_id and a.mp_user_id = c.mp_user_id), false)
  from private.legacy_deployment d
$$;

-- Dá parcela própria a cada cobrança não resolvida que não tem, até `batch` por vez. Repetir não muda nada.
-- A de conta trocada, desconectada ou desconhecida nunca é consultada: vai para resolução manual.
create function private.adopt_legacy(est uuid, batch integer default 200) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  account text;
  due record;
  c public.online_charges;
  intent uuid;
  person uuid;
  guessed boolean;
  adopted integer := 0;
begin
  -- Mesma ordem de travas de `start_charge`: conta, comanda e cobrança.
  select a.mp_user_id into account from public.payment_accounts a where a.establishment_id = est for share;
  for due in
    select x.id, x.tab_id from public.online_charges x
    where x.establishment_id = est and x.status in ('creating', 'pending') and x.intent_id is null
    order by x.tab_id, x.id limit batch
  loop
    perform 1 from public.tabs where id = due.tab_id for update;
    select * into c from public.online_charges x
      where x.id = due.id and x.status in ('creating', 'pending') and x.intent_id is null for update;
    if not found then continue; end if;
    select g.id into person from public.customer_sessions g where g.id = c.session_id;
    insert into public.payment_intents (establishment_id, tab_id, session_id, amount_cents)
    values (c.establishment_id, c.tab_id, person, c.amount_cents) returning id into intent;
    if person is not null then
      insert into public.payment_intent_sessions (intent_id, session_id, establishment_id, tab_id)
      values (intent, person, c.establishment_id, c.tab_id);
    end if;
    -- Linha no formato antigo: o estado que o `status` permite afirmar.
    update public.online_charges x set intent_id = intent, adopted_at = now(),
      state = coalesce(x.state, case when x.status = 'creating' then 'creating' when x.kind = 'pix' then 'waiting_pix' else 'uncertain' end),
      state_at = coalesce(x.state_at, x.created_at)
    where x.id = c.id returning * into c;
    adopted := adopted + 1;
    if c.mp_user_id is not distinct from account and account is not null then continue; end if;

    -- A migração dos estados deu o cartão pendente como em análise sem perguntar ao Mercado Pago. Sem a conta,
    -- não há como conferir, e essa suposição impediria a decisão "não cobrado".
    guessed := c.state = 'in_review' and not exists (select 1 from public.charge_events e
      where e.charge_id = c.id and e.to_state = 'in_review');
    update public.online_charges x set review_reason = coalesce(x.review_reason, 'account_unavailable'),
      state = case when guessed then 'uncertain' else x.state end,
      confirmed_state = case when guessed then null else x.confirmed_state end,
      state_at = case when guessed then now() else x.state_at end
    where x.id = c.id;
    insert into public.charge_events (establishment_id, tab_id, charge_id, from_state, to_state, origin, reason)
    values (c.establishment_id, c.tab_id, c.id, c.state, case when guessed then 'uncertain' else c.state end,
      'legacy', 'account_unavailable');
  end loop;
  return adopted;
end $$;

-- Estabelecimentos com legado por adotar, os mais antigos primeiro.
create function private.legacy_places(batch integer) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select x.establishment_id from public.online_charges x
  where x.status in ('creating', 'pending') and x.intent_id is null
  group by x.establishment_id order by min(x.created_at), x.establishment_id limit batch
$$;

-- O agendador passa a consultar também as encerradas em verificação.
create or replace function private.batch_due(c public.online_charges) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((c.status in ('creating', 'pending') or (c.state = 'not_charged' and c.state_at > now() - interval '30 days')
      or private.legacy_checking(c))
    and not coalesce(c.state = 'creating' and c.state_at > now() - interval '60 seconds', false)
    and (c.retry_at is null or c.retry_at <= now())
    and (c.checked_at is null or c.checked_at < now() - greatest(interval '6 seconds', (now() - c.created_at) / 50))
    and exists (select 1 from public.payment_accounts a
      where a.establishment_id = c.establishment_id and a.mp_user_id = c.mp_user_id), false)
$$;

create or replace function private.claim_batch(run bigint, batch integer)
returns table (id uuid, establishment_id uuid, order_id text, cents integer, kind text, created_at timestamptz,
  mp_user_id text, state text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare since timestamptz;
begin
  select r.started_at into since from private.reconcile_runs r
    join private.reconcile_lock l on l.run_id = r.id and l.expires_at > clock_timestamp()
    where r.id = claim_batch.run;
  if not found then return; end if;
  return query
    with ranked as (
      select x.id, x.checked_at, x.created_at,
        row_number() over (partition by x.establishment_id order by x.checked_at nulls first, x.created_at, x.id) as turn
      from public.online_charges x
      where (x.status in ('creating', 'pending') or x.state = 'not_charged'
          or (x.status = 'ended' and x.state is null and x.mp_order_id is null)) and private.batch_due(x)
        -- A mesma execução não consulta 2 vezes.
        and (x.checked_at is null or x.checked_at < since)),
    picked as (
      select r.id from ranked r order by r.turn, r.checked_at nulls first, r.created_at, r.id limit claim_batch.batch),
    due as materialized (
      select x.id from public.online_charges x
      where x.id in (select p.id from picked p)
        -- Conferido de novo na linha travada: uma tela pode ter separado a mesma agora.
        and private.batch_due(x)
      for update of x skip locked)
    update public.online_charges c set checked_at = now() from due where c.id = due.id
    returning c.id, c.establishment_id, c.mp_order_id, c.amount_cents, c.kind, c.created_at, c.mp_user_id,
      private.charge_state(c.id);
end $$;

create or replace function private.end_run(run bigint, ok boolean, checked_count integer, changed_count integer, failed_count integer)
returns void
language sql security definer set search_path = '' as $$
  update private.reconcile_runs r set
    finished_at = clock_timestamp(),
    result = case when ok then 'ok' else 'failed' end,
    checked = checked_count, changed = changed_count, failed = failed_count,
    remaining = (select count(*) from public.online_charges x
      where (x.status in ('creating', 'pending') or x.state = 'not_charged'
          or (x.status = 'ended' and x.state is null and x.mp_order_id is null)) and private.batch_due(x)
        and (x.checked_at is null or x.checked_at < r.started_at))
  where r.id = run and r.finished_at is null;
  update private.reconcile_lock set expires_at = '-infinity' where run_id = run;
$$;

-- Igual à anterior, mais a encerrada sem número da ordem: só a prova de crédito muda alguma coisa nela.
create or replace function private.charge_found(target uuid, orders jsonb, origin text default 'screen') returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  c public.online_charges;
  known integer;
  approved text[];
begin
  select * into c from public.online_charges where id = target;
  if not found then return false; end if;
  -- Mesma ordem de travas de `move_charge`: comanda e depois cobrança.
  perform 1 from public.tabs where id = c.tab_id for update;
  select * into c from public.online_charges where id = target for update;

  insert into public.charge_orders (establishment_id, tab_id, charge_id, mp_order_id, state)
  select c.establishment_id, c.tab_id, c.id, o ->> 'id', o ->> 'state' from jsonb_array_elements(orders) o
  on conflict (charge_id, mp_order_id) do update set state = excluded.state;

  select count(*), array_agg(x.mp_order_id order by x.id) filter (where x.state = 'approved')
    into known, approved from public.charge_orders x where x.charge_id = c.id;
  if known = 0 then return false; end if;

  if c.status = 'ended' and c.state is null and c.mp_order_id is null then
    if approved is not null then
      perform private.move_charge(c.id, 'approved', origin,
        case when cardinality(approved) >= 2 then 'duplicate_order' end, approved[1]);
    end if;
    return true;
  end if;

  if known = 1 then
    update public.online_charges x set
      mp_order_id = coalesce(x.mp_order_id, (select o.mp_order_id from public.charge_orders o where o.charge_id = c.id)),
      status = case when x.status = 'creating' then 'pending' else x.status end
    where x.id = c.id;
    return false;
  end if;

  if cardinality(approved) >= 2 then
    perform private.move_charge(c.id, 'approved', origin, 'duplicate_order', approved[1]);
  elsif c.status in ('creating', 'pending') and c.review_reason is distinct from 'duplicate_order' then
    if not private.move_charge(c.id, 'uncertain', origin, 'duplicate_order') then
      insert into public.charge_events (establishment_id, tab_id, charge_id, from_state, to_state, origin, reason)
      values (c.establishment_id, c.tab_id, c.id, c.state, 'uncertain', origin, 'duplicate_order');
    end if;
    update public.online_charges set review_reason = 'duplicate_order' where id = c.id;
  end if;
  return true;
end $$;

-- A conta não muda enquanto houver legado em verificação (RF-22).
create or replace function private.held_accounts(est uuid) returns table (mp_user_id text)
language sql stable security definer set search_path = '' as $$
  select c.mp_user_id from public.online_charges c
  where c.establishment_id = est
    and (c.status in ('creating', 'pending') or (c.state = 'not_charged' and c.state_at > now() - interval '30 days')
      or (c.status = 'ended' and c.state is null and private.legacy_checking(c)))
$$;

-- Quantidade e valor de cada grupo do legado, sem nome, mesa ou WhatsApp. Sem `est`, todos os estabelecimentos.
--   open_tab, closed_tab: não resolvidas, pela situação da comanda.
--   other_account: não resolvidas cuja conta não está conectada.
--   ended_searched: encerradas sem número da ordem, em verificação; ended_inventory: as que ninguém consulta.
--   over_total: comandas pagas acima do total, pelo excesso.
create function private.legacy_inventory(est uuid default null)
returns table (establishment_id uuid, grp text, quantity integer, cents bigint)
language sql stable security definer set search_path = '' as $$
  with charges as (
    select c.establishment_id, c.amount_cents::bigint as cents, case
        when c.status = 'ended' then case when private.legacy_checking(c) then 'ended_searched' else 'ended_inventory' end
        when not exists (select 1 from public.payment_accounts a
          where a.establishment_id = c.establishment_id and a.mp_user_id = c.mp_user_id) then 'other_account'
        when t.status = 'open' then 'open_tab'
        else 'closed_tab' end as grp
    from public.online_charges c
    join public.tabs t on t.id = c.tab_id
    cross join private.legacy_deployment d
    where (legacy_inventory.est is null or c.establishment_id = legacy_inventory.est)
      -- Cobrança nova nasce com parcela e nunca é adotada.
      and ((c.status in ('creating', 'pending') and (c.intent_id is null or c.adopted_at is not null))
        or (c.status = 'ended' and c.state is null and c.mp_order_id is null and c.created_at < d.deployed_at))
  ), over as (
    select t.establishment_id, (v.paid - v.total)::bigint as cents, 'over_total' as grp
    from public.tabs t cross join lateral private.tab_totals(t.id) v
    where (legacy_inventory.est is null or t.establishment_id = legacy_inventory.est)
      and exists (select 1 from public.payments p where p.tab_id = t.id and p.voided_at is null)
      and v.paid > v.total
  )
  select x.establishment_id, x.grp, count(*)::integer, sum(x.cents)::bigint
  from (select * from charges union all select establishment_id, cents, grp from over) x
  group by x.establishment_id, x.grp
  order by x.establishment_id, x.grp
$$;

-- O inventário do próprio estabelecimento, para dono e gerente. Para os outros, vazio.
create function public.payment_inventory(est uuid) returns table (grp text, quantity integer, cents bigint)
language sql stable security definer set search_path = '' as $$
  select i.grp, i.quantity, i.cents from private.legacy_inventory(payment_inventory.est) i
  where private.has_role(payment_inventory.est, 'owner', 'manager') and payment_inventory.est is not null
$$;

revoke execute on function private.legacy_checking(public.online_charges), private.adopt_legacy(uuid, integer),
  private.legacy_places(integer), private.legacy_inventory(uuid), public.payment_inventory(uuid) from public;
grant execute on function private.adopt_legacy(uuid, integer), private.legacy_places(integer) to app_server;
grant execute on function public.payment_inventory(uuid) to app_user;

-- Igual à anterior, com o legado num aviso só por estabelecimento, no lugar de 1 por cobrança.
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
        where money and t.establishment_id = est and t.status = 'open'), '')
      || coalesce((select string_agg(c.id::text, ',' order by c.id) from public.online_charges c
        where mine in ('owner', 'manager') and c.establishment_id = est and c.status in ('creating', 'pending')
          and private.needs_decision(c.id)), '')
      -- O aviso de pagamento em confirmação aparece, muda e some sem ninguém recarregar.
      || coalesce((select string_agg(c.id::text || c.status, ',' order by c.id) from public.online_charges c
        where (money or mine = 'courier') and c.establishment_id = est and c.status in ('creating', 'pending')), '')),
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
        union all
        select 'resolver:' || c.id from public.online_charges c
          where mine in ('owner', 'manager') and c.establishment_id = est and c.status in ('creating', 'pending')
            and c.intent_id is not null and c.adopted_at is null and private.needs_decision(c.id)
        union all
        select 'legado:' || est where mine in ('owner', 'manager') and exists (select 1 from public.online_charges c
          where c.establishment_id = est and c.status in ('creating', 'pending')
            and (c.intent_id is null or c.adopted_at is not null) and private.needs_decision(c.id))
      ) a), '[]'::jsonb));
end $function$;
