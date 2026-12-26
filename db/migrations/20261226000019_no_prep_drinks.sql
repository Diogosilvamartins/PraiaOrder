-- Bebida do bar que não precisa de preparo (lata, garrafa): confirmado o pedido, o item já fica pronto para o garçom.
-- A versão anterior do app continua funcionando depois desta migração.
alter table public.products add column needs_prep boolean not null default true;
grant insert (needs_prep), update (needs_prep) on public.products to app_user;

create function private.needs_prep(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.needs_prep or p.station <> 'bar' from public.products p where p.id = target), true)
$$;
revoke execute on function private.needs_prep(uuid) from public;

-- Todo caminho que manda um item para o preparo passa por aqui: confirmação, prazo automático, garçom e PDV.
create function private.skip_prep() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not private.needs_prep(new.product_id) then
    new.progress := 'ready';
    new.ready_at := now();
  end if;
  return new;
end $$;
create trigger skip_prep before update of progress on public.order_items
  for each row when (old.progress = 'queued' and new.progress = 'preparing') execute function private.skip_prep();

-- O estado do pedido acompanha. A baixa do estoque sai do estado do pedido, então acontece do mesmo jeito.
create function private.skipped_prep() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.sync_order(new.order_id);
  return null;
end $$;
create trigger skipped_prep after update of progress on public.order_items
  for each row when (old.progress = 'queued' and new.progress = 'ready') execute function private.skipped_prep();

-- Igual à anterior, mas voltar um pedido para confirmação ignora os itens que nasceram prontos.
create or replace function public.step_order(target uuid, at_station text, from_step text, forward boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders := private.lock_order(target);
  mine text; crew boolean; floor boolean; allowed boolean; next_step text;
begin
  if o.id is null then return 'forbidden'; end if;
  mine := private.role_in(o.establishment_id)::text;
  floor := mine in ('owner', 'manager', 'waiter');
  crew := mine in ('owner', 'manager') or mine = at_station;

  if from_step = 'pending' and forward then
    if not floor and not (mine in ('kitchen', 'bar')
      and exists (select 1 from public.order_items i where i.order_id = target and i.station = mine)) then return 'forbidden'; end if;
    if o.status <> 'pending' then return 'stale'; end if;
    update public.orders set status = 'preparing', approved_at = now(), approved_by = private.uid() where id = target;
    update public.order_items set progress = 'preparing' where order_id = target;
    return 'ok';
  end if;

  -- Daí em diante quem anda o pedido de delivery é a tela de Entregas.
  if from_step in ('ready', 'delivered') and exists (
    select 1 from public.deliveries d where d.order_id = target and (forward or d.status <> 'waiting')) then return 'delivery'; end if;

  allowed := at_station in ('kitchen', 'bar') and case
    when from_step = 'preparing' then crew or (floor and not forward)
    when from_step = 'ready' then case when forward then floor else crew end
    when from_step = 'delivered' then floor and not forward
    else false end;
  if allowed is not true then return 'forbidden'; end if;
  if o.status in ('pending', 'cancelled') or not exists (
    select 1 from public.order_items i where i.order_id = target and i.station = at_station and i.progress = from_step) then
    return 'stale';
  end if;

  if from_step = 'preparing' and not forward then
    -- A bebida que nasce pronta não segura o pedido: ninguém a preparou.
    if exists (select 1 from public.order_items i where i.order_id = target and i.progress <> 'preparing'
      and not (i.progress = 'ready' and i.ready_by is null and not private.needs_prep(i.product_id))) then return 'busy'; end if;
    -- O prazo da aprovação automática recomeça; senão o pedido andaria de novo na mesma hora.
    update public.orders set status = 'pending', approved_at = null, approved_by = null, waiting_since = now() where id = target;
    update public.order_items set progress = 'queued' where order_id = target;
    return 'ok';
  end if;

  next_step := case when forward and from_step = 'preparing' then 'ready' when forward then 'delivered'
    when from_step = 'ready' then 'preparing' else 'ready' end;
  update public.order_items set progress = next_step,
    ready_at = case when from_step = 'preparing' then now() when next_step = 'preparing' then null else ready_at end,
    ready_by = case when from_step = 'preparing' then private.uid() when next_step = 'preparing' then null else ready_by end,
    delivered_at = case when next_step = 'delivered' then now() end,
    delivered_by = case when next_step = 'delivered' then private.uid() end
  where order_id = target and station = at_station and progress = from_step;
  perform private.sync_order(target);
  return 'ok';
end $$;
