-- Fase 3: aprovação do garçom (manual ou por prazo), preparo na cozinha e no bar, entrega e chamada
-- do garçom. A equipe continua sem UPDATE em pedido: toda mudança de estado passa por uma função que
-- confere o perfil e o estado atual. Assim um toque repetido ou atrasado não desfaz nada.

alter table public.orders add column approved_at timestamptz;
alter table public.orders add column approved_by uuid;
-- O andamento é por item: a bebida sai do bar antes de o prato sair da cozinha.
alter table public.order_items add column progress text not null default 'queued'
  check (progress in ('queued', 'preparing', 'ready', 'delivered'));
create index orders_open on public.orders (establishment_id) where status not in ('delivered', 'cancelled');

create table public.waiter_calls (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  spot_id uuid not null references public.spots (id) on delete cascade,
  spot_name text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid
);
-- Uma chamada aberta por local: tocar várias vezes não cria várias.
create unique index waiter_calls_open on public.waiter_calls (spot_id) where resolved_at is null;
create index waiter_calls_establishment on public.waiter_calls (establishment_id) where resolved_at is null;

alter table public.waiter_calls enable row level security;
alter table public.waiter_calls force row level security;
revoke all on public.waiter_calls from public;
do $$ begin
  execute format('create policy owner_functions on public.waiter_calls to %I using (true) with check (true)', current_user);
end $$;
grant select on public.waiter_calls to app_user;
create policy waiter_calls_select on public.waiter_calls for select to app_user
  using (private.role_in(establishment_id) is not null);

-- Aprova o que passou do prazo. Não há agendador: roda antes de qualquer leitura ou decisão, e
-- approved_at guarda o instante do prazo, não o da leitura.
create function private.approve_due(est uuid) returns void
language sql security definer set search_path = '' as $$
  update public.orders o set status = 'approved', approved_at = o.created_at + make_interval(mins => e.auto_approve_minutes)
  from public.establishments e
  where e.id = est and o.establishment_id = est and e.auto_approve_enabled and o.status = 'pending'
    and o.created_at <= now() - make_interval(mins => e.auto_approve_minutes)
$$;

create function private.has_role(est uuid, variadic roles public.member_role[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(private.role_in(est) = any (roles), false)
$$;

-- O estado do pedido sai do estado dos itens.
create function private.sync_order(target uuid) returns void
language sql security definer set search_path = '' as $$
  update public.orders o set status = s.status from (
    select case
      when bool_and(i.progress = 'delivered') then 'delivered'
      when bool_and(i.progress in ('ready', 'delivered')) then 'ready'
      when bool_or(i.progress <> 'queued') then 'preparing'
      else 'approved' end as status
    from public.order_items i where i.order_id = target) s
  where o.id = target and o.status not in ('pending', 'cancelled')
$$;

-- Trava o pedido e devolve a linha já com o prazo aplicado.
create function private.lock_order(target uuid) returns public.orders
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  select * into o from public.orders where id = target;
  if found and private.role_in(o.establishment_id) is not null then
    perform private.approve_due(o.establishment_id);
    select * into o from public.orders where id = target for update;
    return o;
  end if;
  return null;
end $$;

-- Respostas: 'ok', 'stale' (alguém já resolveu) ou 'forbidden'.
create function public.decide_order(target uuid, approve boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare o public.orders := private.lock_order(target);
begin
  if o.id is null or not private.has_role(o.establishment_id, 'owner', 'manager', 'waiter') then return 'forbidden'; end if;
  if o.status <> 'pending' then return 'stale'; end if;
  update public.orders set status = case when approve then 'approved' else 'cancelled' end,
    approved_at = case when approve then now() end, approved_by = private.uid() where id = target;
  if not approve then
    insert into public.audit_log (establishment_id, actor_id, action, details)
    values (o.establishment_id, private.uid(), 'order.rejected', jsonb_build_object('order_id', target, 'number', o.number));
  end if;
  return 'ok';
end $$;

create function public.cancel_order(target uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare o public.orders := private.lock_order(target);
begin
  if o.id is null or not private.has_role(o.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  if o.status in ('delivered', 'cancelled') then return 'stale'; end if;
  update public.orders set status = 'cancelled' where id = target;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (o.establishment_id, private.uid(), 'order.cancelled', jsonb_build_object('order_id', target, 'number', o.number));
  return 'ok';
end $$;

-- Cozinha e bar: cada um só mexe nos próprios itens. step: 'preparing' ou 'ready'.
create function public.prepare_order(target uuid, at_station text, step text) returns text
language plpgsql security definer set search_path = '' as $$
declare o public.orders := private.lock_order(target); changed integer;
begin
  if o.id is null or at_station not in ('kitchen', 'bar') or step not in ('preparing', 'ready')
    or not private.has_role(o.establishment_id, 'owner', 'manager', at_station::public.member_role) then return 'forbidden'; end if;
  if o.status in ('pending', 'cancelled') then return 'stale'; end if;
  update public.order_items set progress = step where order_id = target and station = at_station
    and (progress = 'queued' or (progress = 'preparing' and step = 'ready'));
  get diagnostics changed = row_count;
  if changed = 0 then return 'stale'; end if;
  perform private.sync_order(target);
  return 'ok';
end $$;

create function public.deliver_order(target uuid, at_station text) returns text
language plpgsql security definer set search_path = '' as $$
declare o public.orders := private.lock_order(target); changed integer;
begin
  if o.id is null or not private.has_role(o.establishment_id, 'owner', 'manager', 'waiter') then return 'forbidden'; end if;
  if o.status in ('pending', 'cancelled') then return 'stale'; end if;
  update public.order_items set progress = 'delivered' where order_id = target and station = at_station and progress = 'ready';
  get diagnostics changed = row_count;
  if changed = 0 then return 'stale'; end if;
  perform private.sync_order(target);
  return 'ok';
end $$;

create function public.resolve_call(target uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare est uuid;
begin
  select c.establishment_id into est from public.waiter_calls c where c.id = target;
  if est is null or not private.has_role(est, 'owner', 'manager', 'waiter') then return 'forbidden'; end if;
  update public.waiter_calls set resolved_at = now(), resolved_by = private.uid() where id = target and resolved_at is null;
  return case when found then 'ok' else 'stale' end;
end $$;

-- O que a tela da equipe consulta a cada poucos segundos. `rev` muda quando há o que redesenhar;
-- `alerts` são as novidades que tocam o som para o perfil.
create function public.staff_feed(est uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare mine public.member_role := private.role_in(est); floor boolean;
begin
  if mine is null then return null; end if;
  perform private.approve_due(est);
  floor := mine in ('owner', 'manager', 'waiter');
  return jsonb_build_object(
    'rev', md5(coalesce((select string_agg(o.id::text || o.status || (select string_agg(i.progress, '' order by i.id)
          from public.order_items i where i.order_id = o.id), ',' order by o.id)
        from public.orders o where o.establishment_id = est and o.created_at > now() - interval '1 day'), '')
      || coalesce((select string_agg(c.id::text, ',' order by c.id) from public.waiter_calls c
        where c.establishment_id = est and c.resolved_at is null), '')),
    'alerts', coalesce((select jsonb_agg(a.key) from (
        select 'novo:' || o.id as key from public.orders o where floor and o.establishment_id = est and o.status = 'pending'
        union all
        select 'chamada:' || c.id from public.waiter_calls c where floor and c.establishment_id = est and c.resolved_at is null
        union all
        select distinct 'pronto:' || o.id || ':' || i.station from public.orders o join public.order_items i on i.order_id = o.id
          where floor and o.establishment_id = est and o.status not in ('pending', 'delivered', 'cancelled') and i.progress = 'ready'
        union all
        select distinct 'preparar:' || o.id || ':' || i.station from public.orders o join public.order_items i on i.order_id = o.id
          where mine::text = i.station and o.establishment_id = est and o.status in ('approved', 'preparing', 'ready') and i.progress = 'queued'
      ) a), '[]'::jsonb));
end $$;

-- Cliente.
create function private.call_waiter(hash text) returns text
language plpgsql security definer set search_path = '' as $$
declare v record;
begin
  select * into v from private.session_of(hash);
  if not found then return 'session'; end if;
  insert into public.waiter_calls (establishment_id, spot_id, spot_name) values (v.establishment_id, v.spot_id, v.spot_name)
    on conflict (spot_id) where resolved_at is null do nothing;
  return 'ok';
end $$;

-- Aplica o prazo e diz o que a tela do cliente precisa saber para se atualizar.
create function private.customer_feed(hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v record;
begin
  select * into v from private.session_of(hash);
  if not found then return null; end if;
  perform private.approve_due(v.establishment_id);
  return jsonb_build_object(
    'calling', exists (select 1 from public.waiter_calls c where c.spot_id = v.spot_id and c.resolved_at is null),
    'rev', md5(coalesce((select string_agg(o.id::text || o.status, ',' order by o.id) from public.orders o where o.session_id = v.session_id), '')
      || (select count(*) from public.waiter_calls c where c.spot_id = v.spot_id and c.resolved_at is null)));
end $$;

revoke execute on function private.approve_due(uuid), private.has_role(uuid, public.member_role[]), private.sync_order(uuid),
  private.lock_order(uuid), public.decide_order(uuid, boolean), public.cancel_order(uuid), public.prepare_order(uuid, text, text),
  public.deliver_order(uuid, text), public.resolve_call(uuid), public.staff_feed(uuid), private.call_waiter(text),
  private.customer_feed(text) from public;
grant execute on function public.decide_order(uuid, boolean), public.cancel_order(uuid), public.prepare_order(uuid, text, text),
  public.deliver_order(uuid, text), public.resolve_call(uuid), public.staff_feed(uuid) to app_user;
grant execute on function private.call_waiter(text), private.customer_feed(text) to app_server;
