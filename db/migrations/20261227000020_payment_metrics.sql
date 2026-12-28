-- Métricas, alertas e nível `completa` (RF-37, RF-38, RF-41, RF-24, RNF-05 e RNF-13 da SPEC
-- pagamentos-duplicados-mercado-pago). Nenhum estabelecimento muda de nível aqui. Só acrescenta colunas com padrão,
-- índices e funções; `staff_feed`, `charge_checked` e as funções de nível mantêm a assinatura.
-- Voltar o app: os alertas novos aparecem com texto genérico, e a chave recusada deixa de ser anotada.

-- Quando o Mercado Pago recusou a chave; nulo depois de uma consulta aceita ou de uma chave nova.
alter table public.payment_accounts add column key_rejected_at timestamptz;
-- Consultas que falharam, para as métricas.
alter table public.online_charges add column check_failures integer not null default 0;
-- Pendência com valor em aberto. Mantida por gatilho: o alerta não soma a conta de cada pendência antiga.
alter table public.tab_debts add column open boolean not null default true;
update public.tab_debts d set open = (select m.pending > 0 from private.tab_money(d.tab_id) m);

create index tab_debts_open on public.tab_debts (establishment_id) where open;
create index tab_debt_moves_recovery on public.tab_debt_moves (establishment_id, created_at) where kind = 'recovery';
create index online_charges_parcel_paid on public.online_charges (tab_id) where status = 'paid' and intent_id is not null;
create index online_charges_legacy_ended on public.online_charges (establishment_id)
  where status = 'ended' and state is null and mp_order_id is null;

create function private.sync_debt(target uuid) returns void
language sql security definer set search_path = '' as $$
  update public.tab_debts d set open = m.pending > 0 from private.tab_money(target) m
  where d.tab_id = target and d.open is distinct from (m.pending > 0)
$$;

create function private.sync_debt_after() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.sync_debt(case when tg_table_name = 'tabs' then (to_jsonb(new) ->> 'id')::uuid
    else (to_jsonb(new) ->> 'tab_id')::uuid end);
  return null;
end $$;

-- No fim da transação: os lançamentos de um mesmo pagamento já estão todos gravados.
create constraint trigger sync_debt after insert on public.tab_debt_moves
  deferrable initially deferred for each row execute function private.sync_debt_after();
create constraint trigger sync_debt after insert on public.payment_returns
  deferrable initially deferred for each row execute function private.sync_debt_after();
create constraint trigger sync_debt after insert or update of status, total_cents on public.orders
  deferrable initially deferred for each row execute function private.sync_debt_after();
create constraint trigger sync_debt after update of service_waived, service_percent on public.tabs
  deferrable initially deferred for each row execute function private.sync_debt_after();

-- Atraso tolerado: 2 vezes a frequência que o agendador informou por último, mais 15 min de variação.
-- Sem frequência informada, a configuração inicial (15 min), que dá 45 min.
create function private.late_after() returns interval
language sql stable security definer set search_path = '' as $$
  select make_interval(mins => 2 * coalesce((select r.every_minutes from private.reconcile_runs r order by r.id desc limit 1), 15) + 15)
$$;

-- Falha do agendador, calculada na leitura: cobre erro, agendamento desligado e execução pulada.
create function private.scheduler_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.reconcile_runs r where r.result = 'ok' and r.finished_at > now() - private.late_after())
$$;

-- Pendência elegível sem consulta bem-sucedida além do tolerado, contado do vencimento do intervalo de RF-39.
create function private.charge_late(c public.online_charges) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((c.status in ('creating', 'pending') or (c.state = 'not_charged' and c.state_at > now() - interval '30 days')
      or private.legacy_checking(c))
    and exists (select 1 from public.payment_accounts a
      where a.establishment_id = c.establishment_id and a.mp_user_id = c.mp_user_id)
    and now() > greatest(b.since + greatest(interval '6 seconds', (b.since - c.created_at) / 50), c.retry_at) + private.late_after(), false)
  -- A antiga encerrada só passou a ser consultada quando a correção chegou.
  from (select greatest(coalesce(c.checked_ok_at, c.created_at),
    case when c.status = 'ended' and c.state is null then (select d.deployed_at from private.legacy_deployment d) end) as since) b
$$;

-- Igual à anterior, contando as falhas.
create or replace function private.charge_checked(target uuid, ok boolean, retry_after integer) returns void
language sql security definer set search_path = '' as $$
  update public.online_charges set
    checked_ok_at = case when ok then now() else checked_ok_at end,
    check_failures = check_failures + case when ok then 0 else 1 end,
    retry_at = case when ok then null when retry_after is null then retry_at
      else now() + make_interval(secs => least(greatest(retry_after, 0), 86400)) end
  where id = target
$$;

-- O que o Mercado Pago fez com a chave. Sem `account`, vale a conta conectada.
create function private.key_checked(est uuid, account text, rejected boolean) returns void
language sql security definer set search_path = '' as $$
  update public.payment_accounts set key_rejected_at = case when rejected then coalesce(key_rejected_at, now()) end
  where establishment_id = est and (account is null or mp_user_id = account) and (key_rejected_at is not null) <> rejected
$$;

create function private.key_renewed() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.key_rejected_at := null;
  return new;
end $$;
create trigger key_renewed before update of access_token on public.payment_accounts
  for each row execute function private.key_renewed();

-- Os números do estabelecimento (RF-37). Cortesia, prejuízo, pendência e recuperação nunca se somam.
create function public.payment_metrics(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when private.has_role(est, 'owner', 'manager') then jsonb_build_object(
    'unresolved', (select coalesce(jsonb_agg(jsonb_build_object('state', s.state, 'count', s.count, 'cents', s.cents,
        'oldestMinutes', s.minutes) order by s.state), '[]'::jsonb)
      from (select private.charge_state(c.id) as state, count(*) as count, sum(c.amount_cents) as cents,
          floor(extract(epoch from now() - min(c.created_at)) / 60)::integer as minutes
        from public.online_charges c where c.establishment_id = est and c.status in ('creating', 'pending') group by 1) s),
    'manual', jsonb_build_object(
      'open', (select count(*) from public.online_charges c
        where c.establishment_id = est and c.status in ('creating', 'pending') and private.needs_decision(c.id)),
      'resolved', (select count(distinct a.charge_id) from public.money_actions a
        where a.establishment_id = est and a.action in ('charge.charged', 'charge.not_charged')),
      -- Da marca, ou da criação quando ninguém a tinha visto, até a primeira decisão.
      'avgMinutes', (select round(avg(extract(epoch from d.at - coalesce(c.flagged_at, c.created_at))) / 60)::integer
        from (select a.charge_id, min(a.created_at) as at from public.money_actions a
          where a.establishment_id = est and a.action in ('charge.charged', 'charge.not_charged') group by a.charge_id) d
        join public.online_charges c on c.id = d.charge_id)),
    'duplicates', (select count(*) from (select 1 from public.charge_orders o
          where o.establishment_id = est and o.state = 'approved' group by o.charge_id having count(*) > 1) x)
      + (select count(*) from (select 1 from public.online_charges c
          where c.establishment_id = est and c.status = 'paid' and c.intent_id is not null group by c.intent_id having count(*) > 1) x),
    'excess', (select jsonb_build_object('count', count(*), 'cents', coalesce(sum(e.cents), 0))
      from public.tab_excess e where e.establishment_id = est and e.status = 'open'),
    'recovery', (select jsonb_build_object(
        'loss', coalesce(-sum(m.written_off_cents) filter (where m.classification = 'prejuizo'), 0),
        'courtesy', coalesce(-sum(m.written_off_cents) filter (where m.classification = 'cortesia'), 0))
      from public.tab_debt_moves m where m.establishment_id = est and m.kind in ('recovery', 'recovery_voided')),
    'pixCancels', (select jsonb_build_object(
        'cancelled', count(*) filter (where x.result = 'ok'),
        -- Sem resultado depois de 60 s, a chamada não volta mais.
        'unconfirmed', count(*) filter (where x.result = 'waiting' or (x.result is null and x.created_at < now() - interval '60 seconds')))
      from public.charge_cancels x where x.establishment_id = est),
    'queries', (select jsonb_build_object('lastOkAt', max(c.checked_ok_at), 'failures', coalesce(sum(c.check_failures), 0))
      from public.online_charges c where c.establishment_id = est))
  || (select jsonb_build_object(
      'debts', jsonb_build_object('count', count(*) filter (where m.pending > 0), 'cents', coalesce(sum(m.pending), 0)),
      'loss', jsonb_build_object('count', count(*) filter (where m.loss > 0), 'cents', coalesce(sum(m.loss), 0)),
      'courtesy', jsonb_build_object('count', count(*) filter (where m.courtesy > 0), 'cents', coalesce(sum(m.courtesy), 0)))
    from public.tab_debts d cross join lateral private.tab_money(d.tab_id) m where d.establishment_id = est) end
$$;

-- O que a Plataforma vê: contagens, idades e a situação do agendador. Nenhum valor, nome, mesa ou WhatsApp.
create function public.platform_payment_health() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare every integer;
begin
  if not private.is_platform_admin() then raise insufficient_privilege; end if;
  every := coalesce((select r.every_minutes from private.reconcile_runs r order by r.id desc limit 1), 15);
  return jsonb_build_object(
    'scheduler', jsonb_build_object(
      'ok', private.scheduler_ok(),
      'everyMinutes', every,
      'limitMinutes', (extract(epoch from private.late_after()) / 60)::integer,
      'lastRun', (select jsonb_build_object('startedAt', r.started_at, 'finishedAt', r.finished_at, 'result', r.result,
          'seconds', round(extract(epoch from r.finished_at - r.started_at))::integer)
        from private.reconcile_runs r order by r.id desc limit 1),
      'lastOkAt', (select max(r.finished_at) from private.reconcile_runs r where r.result = 'ok'),
      'failures', (select count(*) from private.reconcile_runs r
        where r.result in ('failed', 'expired') and r.started_at > now() - interval '1 day'),
      'remaining', coalesce((select r.remaining from private.reconcile_runs r where r.finished_at is not null order by r.id desc limit 1), 0)),
    'places', (select coalesce(jsonb_agg(jsonb_build_object('id', p.establishment_id, 'unresolved', p.unresolved,
        'oldestMinutes', p.minutes, 'manual', p.manual, 'late', p.late)), '[]'::jsonb)
      from (select c.establishment_id,
          count(*) filter (where c.status in ('creating', 'pending')) as unresolved,
          coalesce(floor(extract(epoch from now() - min(c.created_at) filter (where c.status in ('creating', 'pending'))) / 60), 0)::integer as minutes,
          count(*) filter (where c.status in ('creating', 'pending') and private.needs_decision(c.id)) as manual,
          count(*) filter (where private.charge_late(c)) as late
        from public.online_charges c
        where c.status in ('creating', 'pending') or c.state = 'not_charged' or (c.status = 'ended' and c.state is null and c.mp_order_id is null)
        group by c.establishment_id) p
      where p.unresolved > 0 or p.late > 0));
end $$;

revoke execute on function private.sync_debt(uuid), private.sync_debt_after(), private.late_after(), private.scheduler_ok(),
  private.charge_late(public.online_charges), private.key_checked(uuid, text, boolean), private.key_renewed(),
  public.payment_metrics(uuid), public.platform_payment_health() from public;
grant execute on function private.key_checked(uuid, text, boolean) to app_server;
grant execute on function public.payment_metrics(uuid), public.platform_payment_health() to app_user;

-- Igual à anterior, mais as chaves de RF-38 que faltavam.
CREATE OR REPLACE FUNCTION public.staff_feed(est uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare mine public.member_role := private.role_in(est); floor boolean; money boolean; watch text[] := '{}';
begin
  if mine is null then return null; end if;
  perform private.approve_due(est);
  floor := mine in ('owner', 'manager', 'waiter');
  money := mine in ('owner', 'manager', 'waiter', 'cashier');
  -- Condições de RF-38 que só dono e gerente recebem. Cada uma é 1 chave até terminar.
  if mine in ('owner', 'manager') then
    watch := array(
      -- Segunda ordem aprovada, enquanto o valor dela não tem destino.
      select 'duplicidade:' || x.charge_id from public.tab_excess x
        where x.establishment_id = est and x.status = 'open' and x.mp_order_id is not null
      union
      -- 2 créditos na mesma parcela, enquanto a comanda está aberta ou sobra valor a resolver.
      select 'duplicidade:' || c.intent_id from public.online_charges c
        where c.tab_id in (select t.id from public.tabs t where t.establishment_id = est and t.status = 'open'
            union select x.tab_id from public.tab_excess x where x.establishment_id = est and x.status = 'open')
          and c.status = 'paid' and c.intent_id is not null and c.state is distinct from 'refunded'
        group by c.intent_id having count(*) > 1
      union all
      select 'pendencia:' || d.id from public.tab_debts d where d.establishment_id = est and d.open
      union all
      -- Crédito depois de "não cobrado" ou de baixa: não há o que confirmar, então avisa por 7 dias.
      (select 'credito:' || e.charge_id from public.charge_events e
        where e.establishment_id = est and e.created_at > now() - interval '7 days'
          and e.from_state = 'not_charged' and e.to_state = 'approved'
      union
      select 'credito:' || p.charge_id from public.tab_debt_moves m join public.payments p on p.id = m.payment_id
        where m.establishment_id = est and m.kind = 'recovery' and m.created_at > now() - interval '7 days'
          and p.charge_id is not null)
      union all
      select 'chave:' || est where exists (select 1 from public.payment_accounts a
        where a.establishment_id = est and a.key_rejected_at is not null)
      union all
      select 'atraso:' || est where exists (select 1 from public.online_charges c
        where c.establishment_id = est
          and (c.status in ('creating', 'pending') or c.state = 'not_charged'
            or (c.status = 'ended' and c.state is null and c.mp_order_id is null))
          and private.charge_late(c)));
  end if;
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
      || coalesce((select string_agg(x.id::text || x.cents, ',' order by x.id) from public.tab_excess x
        where mine in ('owner', 'manager') and x.establishment_id = est and x.status = 'open'), '')
      || coalesce((select string_agg(c.id::text, ',' order by c.id) from public.online_charges c
        where mine in ('owner', 'manager') and c.establishment_id = est and c.status in ('creating', 'pending')
          and private.needs_decision(c.id)), '')
      || coalesce((select string_agg(g.id::text || g.status, ',' order by g.id) from public.charge_disputes g
        where mine in ('owner', 'manager') and g.establishment_id = est), '')
      || coalesce((select string_agg(r.id::text, ',' order by r.id) from public.payment_returns r
        where money and r.establishment_id = est and r.source = 'mercado_pago' and r.created_at > now() - interval '7 days'), '')
      -- O aviso de pagamento em confirmação aparece, muda e some sem ninguém recarregar.
      || coalesce((select string_agg(c.id::text || c.status, ',' order by c.id) from public.online_charges c
        where (money or mine = 'courier') and c.establishment_id = est and c.status in ('creating', 'pending')), '')
      || array_to_string(watch, ',')),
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
        select 'excedente:' || x.id from public.tab_excess x
          where mine in ('owner', 'manager') and x.establishment_id = est and x.status = 'open'
        union all
        select 'estorno:' || r.id from public.payment_returns r
          where mine in ('owner', 'manager') and r.establishment_id = est and r.source = 'mercado_pago'
            and r.created_at > now() - interval '7 days'
        union all
        select 'contestacao:' || g.id from public.charge_disputes g
          where mine in ('owner', 'manager') and g.establishment_id = est
            and (g.status = 'in_process' or g.closed_at > now() - interval '7 days')
        union all
        -- Estorno sem valor confirmado e contestação sem correspondência, inclusive de cobrança já encerrada.
        select 'conferir:' || c.id from public.online_charges c
          where mine in ('owner', 'manager') and c.establishment_id = est
            and c.review_reason in ('partially_refunded', 'dispute_unmatched') and c.created_at > now() - interval '180 days'
        union all
        select 'legado:' || est where mine in ('owner', 'manager') and exists (select 1 from public.online_charges c
          where c.establishment_id = est and c.status in ('creating', 'pending')
            and (c.intent_id is null or c.adopted_at is not null) and private.needs_decision(c.id))
        union all
        select unnest(watch)
      ) a), '[]'::jsonb));
end $function$;

-- Comandas abertas em que pago + reservado passa do total: a lista a conferir antes de subir para `completa`.
create function private.over_reserved(est uuid)
returns table (tab_id uuid, spot text, total integer, paid integer, reserved integer, opened_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select t.id, t.spot_name, v.total, v.paid, r.reserved, t.opened_at
  from public.tabs t cross join lateral private.tab_totals(t.id) v
  cross join lateral (select coalesce(sum(c.amount_cents), 0)::integer as reserved from public.online_charges c
    where c.tab_id = t.id and c.establishment_id = est and c.status in ('creating', 'pending')) r
  where t.establishment_id = est and t.status = 'open' and v.paid + r.reserved > v.total
$$;

-- Dono e gerente veem as comandas; a Plataforma, só a quantidade.
create function public.over_reserved_tabs(est uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if private.has_role(est, 'owner', 'manager') then
    return (select jsonb_build_object('count', count(*), 'tabs', coalesce(jsonb_agg(jsonb_build_object('id', o.tab_id,
        'spot', o.spot, 'total', o.total, 'paid', o.paid, 'reserved', o.reserved, 'over', o.paid + o.reserved - o.total)
        order by o.opened_at, o.tab_id), '[]'::jsonb))
      from private.over_reserved(est) o);
  end if;
  if not private.is_platform_admin() then raise insufficient_privilege; end if;
  return (select jsonb_build_object('count', count(*)) from private.over_reserved(est) o);
end $$;

-- O que o banco consegue conferir para chegar a `target`. O nível `completa` só sai do `online`; o resto das
-- condições dele é confirmado por quem ativa.
create or replace function private.payment_missing(est uuid, target text) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare
  current_level text := coalesce((select p.level from public.payment_protection p where p.establishment_id = est), 'desligada');
  missing text[] := '{}';
begin
  if target = 'online' and current_level = 'desligada' then
    if not private.scheduler_ok() then missing := missing || 'scheduler'::text; end if;
    if exists (select 1 from public.online_charges c where c.establishment_id = est
        and c.status in ('creating', 'pending') and c.intent_id is null) then
      missing := missing || 'legacy'::text;
    end if;
  elsif target = 'completa' and current_level = 'desligada' then
    missing := missing || 'one_step'::text;
  end if;
  return missing;
end $$;

-- Igual à anterior, com as confirmações do próximo nível e a quantidade de comandas a conferir.
create or replace function public.payment_level_status(est uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  current_level text;
  next_level text;
begin
  if not private.is_platform_admin() then raise insufficient_privilege; end if;
  if exists (select 1 from public.establishments e where e.id = est) then
    current_level := coalesce((select p.level from public.payment_protection p where p.establishment_id = est), 'desligada');
    next_level := case current_level when 'desligada' then 'online' when 'online' then 'completa' end;
  end if;
  return jsonb_build_object(
    'level', current_level,
    'next', next_level,
    'missing', to_jsonb(coalesce(private.payment_missing(est, next_level), '{}')),
    'confirm', case next_level when 'online' then '["published", "inventory"]'::jsonb
      when 'completa' then '["published", "over_reserved"]'::jsonb else '[]'::jsonb end,
    'overReserved', (select count(*) from private.over_reserved(est)),
    'unadopted', (select count(*) from public.online_charges c where c.establishment_id = est
      and c.status in ('creating', 'pending') and c.intent_id is null),
    'schedulerOk', private.scheduler_ok(),
    'lastRun', (select jsonb_build_object('startedAt', r.started_at, 'finishedAt', r.finished_at, 'result', r.result)
      from private.reconcile_runs r order by r.id desc limit 1));
end $$;

-- Igual à anterior, liberando `completa` a partir de `online`, com as confirmações dela.
create or replace function public.set_payment_level(est uuid, new_level text, confirmations jsonb default '[]') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  current_level text;
  missing text[];
  needed text[] := '{}';
  code text;
  confirmed jsonb := '[]';
  details jsonb;
begin
  if not private.is_platform_admin() then raise insufficient_privilege; end if;
  if new_level is null or new_level not in ('desligada', 'online', 'completa') then return '["bad"]'; end if;
  perform 1 from public.establishments e where e.id = est for no key update;
  if not found then return '["bad"]'; end if;
  current_level := coalesce((select p.level from public.payment_protection p where p.establishment_id = est), 'desligada');
  if new_level = current_level then return '[]'; end if;

  missing := private.payment_missing(est, new_level);
  if current_level = 'desligada' and new_level = 'online' then
    needed := array['published', 'inventory'];
  elsif current_level = 'online' and new_level = 'completa' then
    needed := array['published', 'over_reserved'];
  end if;
  foreach code in array needed loop
    if coalesce(confirmations ? code, false) then confirmed := confirmed || to_jsonb(code);
    else missing := missing || ('confirm_' || code); end if;
  end loop;
  if cardinality(missing) > 0 then return to_jsonb(missing); end if;

  if new_level = 'desligada' then
    delete from public.payment_protection p where p.establishment_id = est;
  else
    insert into public.payment_protection (establishment_id, level) values (est, new_level)
    on conflict (establishment_id) do update set level = excluded.level, changed_at = now();
  end if;
  details := jsonb_build_object('from', current_level, 'to', new_level, 'confirmations', confirmed);
  -- Quantas comandas ainda passavam do total quando a lista foi confirmada.
  if current_level = 'online' and new_level = 'completa' then
    details := details || jsonb_build_object('overReserved', (select count(*) from private.over_reserved(est)));
  end if;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (est, private.uid(), 'payment.level_changed', details);
  return '[]';
end $$;

revoke execute on function private.over_reserved(uuid), public.over_reserved_tabs(uuid) from public;
grant execute on function public.over_reserved_tabs(uuid) to app_user;
