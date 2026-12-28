-- Avisos do Mercado Pago (webhook): registro dos autênticos e contador dos recusados (RF-21, RF-15, RF-20,
-- RF-24, RF-37, RF-40, RF-44 e RNF-05 da SPEC pagamentos-duplicados-mercado-pago). Só acrescenta tabelas
-- internas e funções; as redefinidas mantêm a assinatura. Sem aviso gravado, tudo se comporta como antes.

-- Aviso autêntico. Nunca o corpo, o valor, a assinatura ou o endereço de quem chamou.
create table private.payment_notices (
  id bigint generated always as identity primary key,
  -- Número da ordem assinado na URL (`data.id`).
  order_id text check (length(order_id) <= 100),
  -- Os dois nulos: nenhuma cobrança daquela conta tem a referência do aviso.
  charge_id uuid references public.online_charges (id),
  establishment_id uuid references public.establishments (id),
  -- Chegada do aviso mais recente: o que chega durante uma consulta segue pendente.
  received_at timestamptz not null default clock_timestamp(),
  -- Consulta com resposta, começada depois da chegada.
  processed_at timestamptz,
  check ((charge_id is null) = (establishment_id is null))
);
-- Repetido não acumula: 1 pendente por cobrança e 1 linha por ordem desconhecida.
create unique index payment_notices_pending on private.payment_notices (charge_id)
  where charge_id is not null and processed_at is null;
create unique index payment_notices_unmatched on private.payment_notices ((coalesce(order_id, '')))
  where charge_id is null;

-- Recusados: 1 linha por hora para toda a plataforma, sem nada de quem chamou.
create table private.webhook_rejects (
  window_start timestamptz primary key,
  rejected bigint not null,
  writes integer not null,
  -- O teto de gravações foi atingido: a contagem é a mínima.
  at_least boolean not null default false
);

do $$
declare t text;
begin
  foreach t in array array['payment_notices', 'webhook_rejects'] loop
    execute format('alter table private.%I enable row level security', t);
    execute format('alter table private.%I force row level security', t);
    execute format('revoke all on private.%I from public', t);
    execute format('create policy owner_functions on private.%I to %I using (true) with check (true)', t, current_user);
  end loop;
end $$;

-- Grava um aviso já autenticado. A cobrança é achada pela referência e só vale se for da conta que mandou.
-- Devolve a cobrança a consultar, ou nada.
create function private.save_notice(order_id text, reference text, account text)
returns table (charge_id uuid, establishment_id uuid)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare c public.online_charges;
begin
  select * into c from public.online_charges x
    where x.id = case when save_notice.reference ~ '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'
        then save_notice.reference::uuid end
      and x.mp_user_id = save_notice.account;
  if not found then
    insert into private.payment_notices (order_id) values (save_notice.order_id)
      on conflict ((coalesce(order_id, ''))) where charge_id is null do nothing;
    return;
  end if;
  insert into private.payment_notices (order_id, charge_id, establishment_id)
    values (save_notice.order_id, c.id, c.establishment_id)
    on conflict (charge_id) where charge_id is not null and processed_at is null
    do update set received_at = clock_timestamp(), order_id = excluded.order_id;
  return query select c.id, c.establishment_id;
end $$;

-- Soma um lote de recusados à janela atual. `false`: o teto de 60 gravações já foi atingido.
create function private.count_rejects(quantity integer) returns boolean
language plpgsql security definer set search_path = '' as $$
declare written integer;
begin
  if quantity is null or quantity < 1 then return true; end if;
  insert into private.webhook_rejects as r (window_start, rejected, writes)
  values (date_trunc('hour', clock_timestamp(), 'UTC'), quantity, 1)
  on conflict (window_start) do update set rejected = r.rejected + excluded.rejected, writes = r.writes + 1,
    at_least = r.writes + 1 >= 60
    where r.writes < 60
  returning r.writes into written;
  return coalesce(written < 60, false);
end $$;

-- A cobrança tem aviso esperando consulta.
create function private.notice_pending(target uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from private.payment_notices n where n.charge_id = target and n.processed_at is null)
$$;

-- Intervalo mínimo entre consultas automáticas (RF-39). Aviso que chegou depois da última consulta espera só
-- os 6 s; se a consulta falhar, a próxima volta a seguir a idade.
create function private.query_gap(target uuid, checked_at timestamptz, created_at timestamptz) returns interval
language sql stable set search_path = '' as $$
  select greatest(interval '6 seconds', case when exists (select 1 from private.payment_notices n
      where n.charge_id = target and n.processed_at is null and n.received_at > checked_at)
    then interval '0' else (now() - created_at) / 50 end)
$$;

-- Igual à anterior, mais a cobrança com aviso pendente, em qualquer estado e de qualquer idade.
create or replace function private.claim_unresolved(est uuid, hash text, target uuid, on_demand boolean, batch integer)
returns table (id uuid, establishment_id uuid, order_id text, cents integer, kind text, created_at timestamptz, mp_user_id text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare scope uuid;
begin
  if (est is null) = (hash is null) then
    raise exception 'Informe o estabelecimento ou a sessão' using errcode = '42501';
  end if;
  scope := coalesce(est, (select s.establishment_id from public.customer_sessions s where s.token_hash = hash and s.expires_at > now()));
  return query
    with due as materialized (
      select x.id from public.online_charges x
      join public.payment_accounts a on a.establishment_id = x.establishment_id and a.mp_user_id = x.mp_user_id
      where x.establishment_id = scope and (target is null or x.id = target)
        and (x.status in ('creating', 'pending') or (x.state = 'not_charged' and x.state_at > now() - interval '30 days')
          or private.notice_pending(x.id))
        -- Envio ainda em andamento: quem vai gravar o resultado é quem enviou.
        and not coalesce(x.state = 'creating' and x.state_at > now() - interval '60 seconds', false)
        and (x.retry_at is null or x.retry_at <= now())
        and (x.checked_at is null or x.checked_at < now() - case when on_demand then interval '6 seconds'
          else private.query_gap(x.id, x.checked_at, x.created_at) end)
      order by x.status not in ('creating', 'pending'), x.checked_at nulls first, x.created_at limit batch
      for update of x skip locked)
    update public.online_charges c set checked_at = now() from due where c.id = due.id
    returning c.id, c.establishment_id, c.mp_order_id, c.amount_cents, c.kind, c.created_at, c.mp_user_id;
end $$;

create or replace function private.batch_due(c public.online_charges) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((c.status in ('creating', 'pending') or (c.state = 'not_charged' and c.state_at > now() - interval '30 days')
      or private.legacy_checking(c) or private.notice_pending(c.id))
    and not coalesce(c.state = 'creating' and c.state_at > now() - interval '60 seconds', false)
    and (c.retry_at is null or c.retry_at <= now())
    and (c.checked_at is null or c.checked_at < now() - private.query_gap(c.id, c.checked_at, c.created_at))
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
          or (x.status = 'ended' and x.state is null and x.mp_order_id is null)
          or x.id in (select n.charge_id from private.payment_notices n where n.processed_at is null))
        and private.batch_due(x)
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
          or (x.status = 'ended' and x.state is null and x.mp_order_id is null)
          or x.id in (select n.charge_id from private.payment_notices n where n.processed_at is null))
        and private.batch_due(x)
        and (x.checked_at is null or x.checked_at < r.started_at))
  where r.id = run and r.finished_at is null;
  update private.reconcile_lock set expires_at = '-infinity' where run_id = run;
$$;

-- Igual à anterior, encerrando o aviso que a consulta respondida cobriu. Falha deixa o aviso pendente.
create or replace function private.charge_checked(target uuid, ok boolean, retry_after integer) returns void
language sql security definer set search_path = '' as $$
  update public.online_charges set
    checked_ok_at = case when ok then now() else checked_ok_at end,
    check_failures = check_failures + case when ok then 0 else 1 end,
    retry_at = case when ok then null when retry_after is null then retry_at
      else now() + make_interval(secs => least(greatest(retry_after, 0), 86400)) end
  where id = target;
  update private.payment_notices n set processed_at = clock_timestamp()
  from public.online_charges c
  where ok and c.id = target and n.charge_id = target and n.processed_at is null and n.received_at <= c.checked_at;
$$;

-- Igual à anterior, com as 2 contagens do webhook, sem separar por estabelecimento.
create or replace function public.platform_payment_health() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare every integer;
begin
  if not private.is_platform_admin() then raise insufficient_privilege; end if;
  every := coalesce((select r.every_minutes from private.reconcile_runs r order by r.id desc limit 1), 15);
  return jsonb_build_object(
    'webhook', jsonb_build_object(
      'rejects', (select coalesce(jsonb_agg(jsonb_build_object('window', r.window_start, 'count', r.rejected,
          'atLeast', r.at_least) order by r.window_start desc), '[]'::jsonb)
        from private.webhook_rejects r where r.window_start > now() - interval '1 day'),
      'unmatched', (select count(*) from private.payment_notices n where n.charge_id is null)),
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

revoke execute on function private.save_notice(text, text, text), private.count_rejects(integer),
  private.notice_pending(uuid), private.query_gap(uuid, timestamptz, timestamptz) from public;
grant execute on function private.save_notice(text, text, text), private.count_rejects(integer) to app_server;
