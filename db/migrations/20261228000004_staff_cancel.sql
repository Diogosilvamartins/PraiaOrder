-- O vínculo guarda a permissão individual. O app só tem UPDATE da coluna role.
alter table public.memberships add column request_cancel boolean not null default false;

create table private.staff_cancellations (
  order_id uuid primary key references public.orders(id) on delete cascade,
  establishment_id uuid not null references public.establishments(id),
  requester uuid not null,
  reason text not null,
  requested_at timestamptz not null default now(),
  decision text check (decision in ('cancel', 'keep', 'review')),
  decided_by uuid,
  decided_at timestamptz
);
create index staff_cancel_open on private.staff_cancellations(establishment_id) where decision is null;
alter table private.staff_cancellations enable row level security;
alter table private.staff_cancellations force row level security;
revoke all on private.staff_cancellations from public, app_user, app_server;
do $$ begin
  execute format('create policy owner_functions on private.staff_cancellations to %I using (true) with check (true)', current_user);
end $$;

create function public.allow_cancel_request(est uuid, person uuid, allowed boolean) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_role(est, 'owner') or allowed is null then return 'forbidden'; end if;
  update public.memberships m set request_cancel = allowed
    where m.establishment_id = est and m.user_id = person and m.role not in ('owner','courier');
  if not found then return 'forbidden'; end if;
  perform private.log_money(est, 'order.request_permission',
    jsonb_build_object('user_id', person, 'allowed', allowed, 'result', 'ok'));
  return 'ok';
end $$;

-- No PDV o comprovante tem a chave do lançamento. Em Pedidos temos o id da venda.
create function public.request_sale_cancel(est uuid, target uuid, by_key boolean, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare o public.orders; note text := private.safe_text(why);
begin
  if not private.has_role(est,'manager','cashier','waiter','kitchen','bar') then return 'forbidden'; end if;
  perform 1 from public.memberships m where m.establishment_id = est and m.user_id = private.uid()
    and m.request_cancel for share;
  if not found then return 'forbidden'; end if;
  if note is null then return 'bad'; end if;
  select * into o from public.orders x where x.establishment_id = est and
    case when by_key then x.idempotency_key = target and x.created_by = private.uid() else x.id = target end for update;
  if not found then return 'forbidden'; end if;
  if o.status = 'cancelled' or (o.status = 'delivered' and o.created_by is null)
    or exists (select 1 from public.cancel_requests where order_id = o.id and status = 'waiting') then return 'stale'; end if;
  insert into private.staff_cancellations(order_id, establishment_id, requester, reason)
    values (o.id, est, private.uid(), note) on conflict do nothing;
  if not found then return 'stale'; end if;
  perform private.log_money(est, 'order.cancel_requested',
    jsonb_build_object('order_id', o.id, 'number', o.number, 'reason', note, 'result', 'ok'));
  return 'ok';
end $$;

-- A decisão usa a regra financeira existente. A análise de venda entregue nunca movimenta o caixa.
create function public.resolve_sale_cancel(target uuid, choice text, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare o public.orders; req private.staff_cancellations; outcome text;
begin
  select * into o from public.orders where id = target;
  if not found or not private.has_role(o.establishment_id,'owner','manager') then return 'forbidden'; end if;
  o := private.lock_sale(target);
  if o.id is null or o.status = 'cancelled' then return 'stale'; end if;
  select * into req from private.staff_cancellations where order_id = target and decision is null for update;
  if not found then return 'stale'; end if;
  if choice is null or choice not in ('cancel','keep','review') or private.safe_text(why) is null then return 'bad'; end if;
  if choice = 'cancel' then
    if o.status = 'delivered' then return 'stale'; end if;
    outcome := public.cancel_order(target, why);
    if outcome is distinct from 'ok' then return coalesce(outcome,'forbidden'); end if;
  elsif choice = 'review' and o.status <> 'delivered' then return 'stale';
  end if;
  update private.staff_cancellations set decision = choice, decided_by = private.uid(), decided_at = now()
    where order_id = target;
  perform private.log_money(o.establishment_id, 'order.request_decided',
    jsonb_build_object('order_id', target, 'number', o.number, 'requester', req.requester,
      'reason', private.safe_text(why), 'decision', choice, 'result', 'ok'));
  return 'ok';
end $$;

-- Somente a gestão recebe justificativas. O quadro recebe a situação dos pedidos visíveis.
create function public.sale_requests(est uuid, ids uuid[]) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'states', coalesce((select jsonb_object_agg(o.id, coalesce(r.decision,
        case when r.order_id is not null then 'waiting' else 'available' end))
      from public.orders o left join private.staff_cancellations r on r.order_id = o.id
      where o.establishment_id = est and o.id = any(ids) and o.status <> 'cancelled'
        and (o.status <> 'delivered' or o.created_by is not null or r.order_id is not null)
        and (m.request_cancel or (m.role in ('owner','manager') and r.order_id is not null))), '{}'::jsonb),
    'queue', coalesce((select jsonb_agg(jsonb_build_object('id',o.id,'number',o.number,'spot',o.spot_name,
        'cents',o.total_cents,'delivered',o.status = 'delivered','reason',r.reason,'name',p.username)
        order by r.requested_at)
      from private.staff_cancellations r join public.orders o on o.id = r.order_id
      left join public.profiles p on p.user_id = r.requester
      where r.establishment_id = est and r.decision is null and o.status <> 'cancelled'
        and m.role in ('owner','manager')), '[]'::jsonb))
  from public.memberships m where m.establishment_id = est and m.user_id = private.uid()
    and private.role_in(est) <> 'courier'
$$;

create function public.sale_request_rev(est uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when private.has_role(est,'owner','manager') or m.request_cancel then
    md5(m.request_cancel::text || coalesce((select string_agg(r.order_id::text, ',' order by r.order_id)
      from private.staff_cancellations r where r.establishment_id = est and r.decision is null),''))
    else '' end
  from public.memberships m where m.establishment_id = est and m.user_id = private.uid() and private.role_in(est) is not null
$$;

revoke execute on function public.allow_cancel_request(uuid,uuid,boolean), public.request_sale_cancel(uuid,uuid,boolean,text),
  public.resolve_sale_cancel(uuid,text,text), public.sale_requests(uuid,uuid[]), public.sale_request_rev(uuid) from public;
grant execute on function public.allow_cancel_request(uuid,uuid,boolean), public.request_sale_cancel(uuid,uuid,boolean,text),
  public.resolve_sale_cancel(uuid,text,text), public.sale_requests(uuid,uuid[]), public.sale_request_rev(uuid) to app_user;
