-- Conciliação das cobranças sem resposta: quem consultar, de quanto em quanto tempo e o que a busca achou (RF-10, RF-39).
-- Só acrescenta: `claim_charges` continua igual, e o app anterior segue funcionando.

alter table public.online_charges
  -- Antes disto, o Mercado Pago pediu para não consultar (`Retry-After`).
  add column retry_at timestamptz,
  -- Última consulta que teve resposta legível.
  add column checked_ok_at timestamptz;

-- Todas as não resolvidas, com ou sem número da ordem. O índice anterior continua para o app anterior.
create index online_charges_unresolved on public.online_charges (establishment_id, checked_at)
  where status in ('creating', 'pending');

-- Ordens achadas pela referência: pode haver mais de uma para a mesma cobrança.
create table public.charge_orders (
  id bigint generated always as identity primary key,
  establishment_id uuid not null references public.establishments (id),
  tab_id uuid not null,
  charge_id uuid not null references public.online_charges (id),
  mp_order_id text not null,
  state text not null,
  found_at timestamptz not null default now(),
  unique (charge_id, mp_order_id),
  foreign key (tab_id, establishment_id) references public.tabs (id, establishment_id)
);

alter table public.charge_orders enable row level security;
alter table public.charge_orders force row level security;
revoke all on public.charge_orders from public;
do $$ begin
  execute format('create policy owner_functions on public.charge_orders to %I using (true) with check (true)', current_user);
end $$;

-- Separa para consulta as cobranças não resolvidas de um estabelecimento, pela equipe (`est`) ou pela sessão (`hash`).
-- Intervalo: o maior entre 6 s, 1/50 da idade e o `Retry-After`; sob demanda, a idade não conta.
-- Só vai a cobrança da conta que está conectada: a chave de uma conta nunca consulta a cobrança de outra.
create function private.claim_unresolved(est uuid, hash text, target uuid, on_demand boolean, batch integer)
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
      where x.establishment_id = scope and x.status in ('creating', 'pending') and (target is null or x.id = target)
        -- Envio ainda em andamento: quem vai gravar o resultado é quem enviou.
        and not coalesce(x.state = 'creating' and x.state_at > now() - interval '60 seconds', false)
        and (x.retry_at is null or x.retry_at <= now())
        and (x.checked_at is null or x.checked_at < now() - greatest(interval '6 seconds',
          case when on_demand then interval '0' else (now() - x.created_at) / 50 end))
      order by x.checked_at nulls first, x.created_at limit batch
      for update of x skip locked)
    update public.online_charges c set checked_at = now() from due where c.id = due.id
    returning c.id, c.establishment_id, c.mp_order_id, c.amount_cents, c.kind, c.created_at, c.mp_user_id;
end $$;

-- Resultado de uma consulta. `ok` é resposta legível, mesmo que não tenha achado nada.
create function private.charge_checked(target uuid, ok boolean, retry_after integer) returns void
language sql security definer set search_path = '' as $$
  update public.online_charges set
    checked_ok_at = case when ok then now() else checked_ok_at end,
    retry_at = case when ok then null when retry_after is null then retry_at
      else now() + make_interval(secs => least(greatest(retry_after, 0), 86400)) end
  where id = target
$$;

-- Ordens achadas pela referência, já conferidas em referência e valor: `[{"id": ..., "state": ...}]`.
-- Com uma ordem só, grava o número dela e devolve `false`: quem chama aplica o estado.
-- Com mais de uma, decide aqui e devolve `true`: as duas aprovadas valem 1 pagamento;
-- senão, a cobrança segue reservada, sem número da ordem, para resolução manual.
create function private.charge_found(target uuid, orders jsonb, origin text default 'screen') returns boolean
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

-- Passa a dizer de que conta é a chave, para nunca consultar a cobrança de uma conta com a chave de outra.
create or replace function private.payment_token(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('access', access_token, 'renew', expires_at < now() + interval '30 days', 'account', mp_user_id)
  from public.payment_accounts where establishment_id = est
$$;

revoke execute on function private.claim_unresolved(uuid, text, uuid, boolean, integer), private.charge_checked(uuid, boolean, integer),
  private.charge_found(uuid, jsonb, text) from public;
grant execute on function private.claim_unresolved(uuid, text, uuid, boolean, integer), private.charge_checked(uuid, boolean, integer),
  private.charge_found(uuid, jsonb, text) to app_server;
