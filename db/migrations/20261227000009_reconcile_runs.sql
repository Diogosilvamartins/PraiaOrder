-- Execução global da conciliação: trava com vencimento, registro de cada execução e lote em rodízio
-- (RF-20, RF-24, RF-37, RF-39 e RF-40). Só acrescenta: o app anterior segue funcionando.

create table private.reconcile_runs (
  id bigint generated always as identity primary key,
  -- Id da execução no agendador (`ce-id`): repetido, não refaz o lote.
  external_id text unique,
  started_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  -- `expired`: a trava venceu sem a execução terminar.
  result text check (result in ('ok', 'failed', 'expired')),
  checked integer not null default 0,
  changed integer not null default 0,
  failed integer not null default 0,
  -- Pendências elegíveis que ficaram para a próxima.
  remaining integer not null default 0,
  -- Frequência informada por quem chamou, em minutos.
  every_minutes integer
);

-- Uma linha só: quem tem a trava e até quando.
create table private.reconcile_lock (
  id boolean primary key default true check (id),
  run_id bigint references private.reconcile_runs (id),
  expires_at timestamptz not null default '-infinity'
);
insert into private.reconcile_lock default values;

do $$
declare t text;
begin
  foreach t in array array['reconcile_runs', 'reconcile_lock'] loop
    execute format('alter table private.%I enable row level security', t);
    execute format('alter table private.%I force row level security', t);
    execute format('revoke all on private.%I from public', t);
    execute format('create policy owner_functions on private.%I to %I using (true) with check (true)', t, current_user);
  end loop;
end $$;

-- Pega a trava e registra a execução. Nulo: há outra em andamento, ou este id já rodou.
create function private.begin_run(external text, every_minutes integer, lease_seconds integer) returns bigint
language plpgsql security definer set search_path = '' as $$
declare run bigint;
begin
  -- Quem chega junto espera aqui e, ao seguir, já vê a trava nova.
  perform 1 from private.reconcile_lock l where l.expires_at <= clock_timestamp() for update;
  if not found then return null; end if;
  insert into private.reconcile_runs (external_id, every_minutes) values (external, begin_run.every_minutes)
    on conflict (external_id) do nothing returning id into run;
  if run is null then return null; end if;
  update private.reconcile_runs r set result = 'expired' where r.finished_at is null and r.result is null and r.id <> run;
  update private.reconcile_lock set run_id = run, expires_at = clock_timestamp() + make_interval(secs => lease_seconds);
  return run;
end $$;

-- Pendência elegível agora. Os critérios e o intervalo são os de `claim_unresolved` sem pedido de uma pessoa,
-- e só vale a cobrança da conta que está conectada.
create function private.batch_due(c public.online_charges) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((c.status in ('creating', 'pending') or (c.state = 'not_charged' and c.state_at > now() - interval '30 days'))
    and not coalesce(c.state = 'creating' and c.state_at > now() - interval '60 seconds', false)
    and (c.retry_at is null or c.retry_at <= now())
    and (c.checked_at is null or c.checked_at < now() - greatest(interval '6 seconds', (now() - c.created_at) / 50))
    and exists (select 1 from public.payment_accounts a
      where a.establishment_id = c.establishment_id and a.mp_user_id = c.mp_user_id), false)
$$;

-- Separa até `batch` cobranças de todos os estabelecimentos, inclusive suspensos. Rodízio: a 1ª de cada
-- estabelecimento, depois a 2ª, sempre das consultadas há mais tempo. Só quem tem a trava separa.
create function private.claim_batch(run bigint, batch integer)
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
      where (x.status in ('creating', 'pending') or x.state = 'not_charged') and private.batch_due(x)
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

-- Fecha a execução e solta a trava, se ainda for dela.
create function private.end_run(run bigint, ok boolean, checked_count integer, changed_count integer, failed_count integer)
returns void
language sql security definer set search_path = '' as $$
  update private.reconcile_runs r set
    finished_at = clock_timestamp(),
    result = case when ok then 'ok' else 'failed' end,
    checked = checked_count, changed = changed_count, failed = failed_count,
    remaining = (select count(*) from public.online_charges x
      where (x.status in ('creating', 'pending') or x.state = 'not_charged') and private.batch_due(x)
        and (x.checked_at is null or x.checked_at < r.started_at))
  where r.id = run and r.finished_at is null;
  update private.reconcile_lock set expires_at = '-infinity' where run_id = run;
$$;

revoke execute on function private.begin_run(text, integer, integer), private.batch_due(public.online_charges),
  private.claim_batch(bigint, integer), private.end_run(bigint, boolean, integer, integer, integer) from public;
grant execute on function private.begin_run(text, integer, integer), private.claim_batch(bigint, integer),
  private.end_run(bigint, boolean, integer, integer, integer) to app_server;
