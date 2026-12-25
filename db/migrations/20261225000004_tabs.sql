-- Fase 4: comanda por local, recebimentos registrados pela equipe e taxa de serviço opcional.
-- Dinheiro só muda por função: a equipe não tem INSERT, UPDATE nem DELETE em comanda ou pagamento.

alter table public.establishments add column service_percent integer not null default 0 check (service_percent between 0 and 20);
grant update (service_percent) on public.establishments to app_user;

create table public.tabs (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id),
  spot_id uuid references public.spots (id) on delete set null,
  spot_name text not null,
  status text not null default 'open' check (status in ('open', 'closed')),
  -- A taxa de serviço é opcional por lei: o cliente pode pedir para tirar.
  service_waived boolean not null default false,
  -- Percentual congelado no fechamento, para mudar a configuração não reescrever o passado.
  service_percent integer,
  bill_requested_at timestamptz,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_by uuid,
  unique (id, establishment_id)
);
create unique index tabs_open_spot on public.tabs (spot_id) where status = 'open';
create index tabs_establishment on public.tabs (establishment_id, status, opened_at desc);

alter table public.orders add column tab_id uuid references public.tabs (id);
create index orders_tab on public.orders (tab_id);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id),
  tab_id uuid not null,
  method text not null check (method in ('cash', 'card', 'pix')),
  amount_cents integer not null check (amount_cents > 0),
  -- Repetir o mesmo toque (internet ruim) não registra duas vezes.
  request_key uuid not null,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  voided_at timestamptz,
  voided_by uuid,
  unique (tab_id, request_key),
  foreign key (tab_id, establishment_id) references public.tabs (id, establishment_id)
);

do $$
declare t text;
begin
  foreach t in array array['tabs', 'payments'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public', t);
    execute format('create policy owner_functions on public.%I to %I using (true) with check (true)', t, current_user);
    execute format('grant select on public.%I to app_user', t);
    execute format('create policy %I on public.%I for select to app_user using (private.role_in(establishment_id) in (''owner'', ''manager'', ''cashier'', ''waiter''))', t || '_select', t);
  end loop;
end $$;

-- O pedido entra na comanda aberta do local; sem nenhuma, abre uma.
create function private.assign_tab() returns trigger
language plpgsql security definer set search_path = '' as $$
declare spot uuid;
begin
  select c.spot_id into spot from public.customer_sessions c where c.id = new.session_id;
  if spot is null then return new; end if;
  -- Repete se a comanda fechar entre as duas linhas: um pedido nunca pode ficar fora da conta.
  while new.tab_id is null loop
    insert into public.tabs (establishment_id, spot_id, spot_name) values (new.establishment_id, spot, new.spot_name)
      on conflict (spot_id) where status = 'open' do nothing;
    select t.id into new.tab_id from public.tabs t where t.spot_id = spot and t.status = 'open' for update;
  end loop;
  return new;
end $$;
create trigger assign_tab before insert on public.orders for each row execute function private.assign_tab();

-- A única conta de valores. Pedido cancelado não entra.
create function private.tab_totals(target uuid)
returns table (subtotal integer, service integer, total integer, paid integer)
language sql stable security definer set search_path = '' as $$
  select s.subtotal, f.service, s.subtotal + f.service, p.paid
  from public.tabs t
  join public.establishments e on e.id = t.establishment_id
  cross join lateral (select coalesce(sum(o.total_cents), 0)::integer as subtotal
    from public.orders o where o.tab_id = t.id and o.status <> 'cancelled') s
  cross join lateral (select case when t.service_waived then 0
    else round(s.subtotal * coalesce(t.service_percent, e.service_percent) / 100.0)::integer end as service) f
  cross join lateral (select coalesce(sum(x.amount_cents), 0)::integer as paid
    from public.payments x where x.tab_id = t.id and x.voided_at is null) p
  where t.id = target
$$;

create function private.close_if_paid(target uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v record; t public.tabs;
begin
  select * into v from private.tab_totals(target);
  if v.paid < v.total then return false; end if;
  update public.tabs x set status = 'closed', closed_at = now(), closed_by = private.uid(),
    service_percent = e.service_percent, bill_requested_at = null
  from public.establishments e where x.id = target and e.id = x.establishment_id and x.status = 'open'
  returning x.* into t;
  -- Quem estava no local precisa ler o QR de novo, e não vê a comanda do próximo cliente.
  update public.customer_sessions set expires_at = now() where spot_id = t.spot_id and expires_at > now();
  return true;
end $$;

-- Trava a comanda, se o usuário for do salão ou do caixa daquele lugar.
create function private.lock_tab(target uuid) returns public.tabs
language plpgsql security definer set search_path = '' as $$
declare t public.tabs;
begin
  select * into t from public.tabs where id = target;
  if found and private.has_role(t.establishment_id, 'owner', 'manager', 'cashier', 'waiter') then
    select * into t from public.tabs where id = target for update;
    return t;
  end if;
  return null;
end $$;

-- Respostas: 'ok', 'closed' (quitou e fechou), 'stale', 'forbidden' ou 'bad' (valor acima do que falta).
create function public.add_payment(target uuid, pay_method text, cents integer, key uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare t public.tabs := private.lock_tab(target); v record;
begin
  if t.id is null then return 'forbidden'; end if;
  if exists (select 1 from public.payments p where p.tab_id = target and p.request_key = key) then return 'ok'; end if;
  if t.status <> 'open' then return 'stale'; end if;
  select * into v from private.tab_totals(target);
  if cents is null or cents <= 0 or cents > v.total - v.paid or pay_method not in ('cash', 'card', 'pix') then return 'bad'; end if;
  insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by)
  values (t.establishment_id, target, pay_method, cents, key, private.uid());
  return case when private.close_if_paid(target) then 'closed' else 'ok' end;
end $$;

-- Comanda sem nada a pagar (tudo cancelado, por exemplo) fecha sem recebimento.
create function public.close_tab(target uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare t public.tabs := private.lock_tab(target);
begin
  if t.id is null then return 'forbidden'; end if;
  if t.status <> 'open' then return 'stale'; end if;
  return case when private.close_if_paid(target) then 'closed' else 'bad' end;
end $$;

create function public.set_tab_service(target uuid, waived boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare t public.tabs := private.lock_tab(target); v record;
begin
  if t.id is null then return 'forbidden'; end if;
  if t.status <> 'open' then return 'stale'; end if;
  update public.tabs set service_waived = waived where id = target;
  select * into v from private.tab_totals(target);
  -- Tirar a taxa depois de já ter recebido mais que o novo total deixaria a conta negativa.
  if v.paid > v.total then
    update public.tabs set service_waived = t.service_waived where id = target;
    return 'bad';
  end if;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (t.establishment_id, private.uid(), 'tab.service', jsonb_build_object('tab_id', target, 'waived', waived));
  return 'ok';
end $$;

-- Desfazer recebimento e reabrir comanda é de dono ou gerente, e fica na auditoria.
create function public.void_payment(target uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare p public.payments; t public.tabs;
begin
  select * into p from public.payments where id = target;
  if p.id is null or not private.has_role(p.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  t := private.lock_tab(p.tab_id);
  if t.status <> 'open' then return 'stale'; end if;
  update public.payments set voided_at = now(), voided_by = private.uid() where id = target and voided_at is null;
  if not found then return 'stale'; end if;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (p.establishment_id, private.uid(), 'payment.voided', jsonb_build_object('payment_id', target, 'cents', p.amount_cents));
  return 'ok';
end $$;

create function public.reopen_tab(target uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare t public.tabs := private.lock_tab(target);
begin
  if t.id is null or not private.has_role(t.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  if t.status <> 'closed' or exists (select 1 from public.tabs x where x.spot_id = t.spot_id and x.status = 'open') then return 'stale'; end if;
  update public.tabs set status = 'open', closed_at = null, closed_by = null, service_percent = null where id = target;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (t.establishment_id, private.uid(), 'tab.reopened', jsonb_build_object('tab_id', target));
  return 'ok';
end $$;

-- Comandas abertas e as fechadas nas últimas 12 horas, com os valores já calculados.
create function public.list_tabs(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'spot', t.spot_name, 'status', t.status, 'waived', t.service_waived,
      'billRequested', t.bill_requested_at is not null,
      'opened', to_char(t.opened_at at time zone 'America/Bahia', 'HH24:MI'),
      'subtotal', v.subtotal, 'service', v.service, 'total', v.total, 'paid', v.paid,
      'items', coalesce((select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity,
            'cents', i.unit_price_cents * i.quantity) order by o.number, i.product_name, i.id)
          from public.orders o join public.order_items i on i.order_id = o.id
          where o.tab_id = t.id and o.status <> 'cancelled'), '[]'::jsonb),
      'payments', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'method', p.method, 'cents', p.amount_cents,
            'by', (select f.username from public.profiles f where f.user_id = p.created_by)) order by p.created_at)
          from public.payments p where p.tab_id = t.id and p.voided_at is null), '[]'::jsonb))
    order by t.status desc, t.bill_requested_at nulls last, t.opened_at), '[]'::jsonb)
  from public.tabs t cross join lateral private.tab_totals(t.id) v
  where t.establishment_id = est and private.has_role(est, 'owner', 'manager', 'cashier', 'waiter')
    and (t.status = 'open' or t.closed_at > now() - interval '12 hours')
$$;

-- Cliente: a comanda aberta do local em que está.
create function private.customer_tab(hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('billRequested', t.bill_requested_at is not null,
    'subtotal', v.subtotal, 'service', v.service, 'total', v.total, 'paid', v.paid)
  from private.session_of(hash) s
  join public.tabs t on t.spot_id = s.spot_id and t.status = 'open'
  cross join lateral private.tab_totals(t.id) v
$$;

create function private.request_bill(hash text) returns text
language plpgsql security definer set search_path = '' as $$
declare v record;
begin
  select * into v from private.session_of(hash);
  if not found then return 'session'; end if;
  update public.tabs set bill_requested_at = coalesce(bill_requested_at, now()) where spot_id = v.spot_id and status = 'open';
  return 'ok';
end $$;

-- As consultas periódicas passam a enxergar comanda e conta pedida.
create or replace function public.staff_feed(est uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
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
      || coalesce((select string_agg(c.id::text, ',' order by c.id) from public.waiter_calls c
        where c.establishment_id = est and c.resolved_at is null), '')
      || coalesce((select string_agg(t.id::text || t.status || t.service_waived::text || (t.bill_requested_at is not null)::text
            || (select count(*) from public.payments p where p.tab_id = t.id and p.voided_at is null), ',' order by t.id)
        from public.tabs t where t.establishment_id = est and t.opened_at > now() - interval '1 day'), '')),
    'alerts', coalesce((select jsonb_agg(a.key) from (
        select 'novo:' || o.id as key from public.orders o where floor and o.establishment_id = est and o.status = 'pending'
        union all
        select 'chamada:' || c.id from public.waiter_calls c where floor and c.establishment_id = est and c.resolved_at is null
        union all
        select 'conta:' || t.id from public.tabs t where money and t.establishment_id = est and t.status = 'open' and t.bill_requested_at is not null
        union all
        select distinct 'pronto:' || o.id || ':' || i.station from public.orders o join public.order_items i on i.order_id = o.id
          where floor and o.establishment_id = est and o.status not in ('pending', 'delivered', 'cancelled') and i.progress = 'ready'
        union all
        select distinct 'preparar:' || o.id || ':' || i.station from public.orders o join public.order_items i on i.order_id = o.id
          where mine::text = i.station and o.establishment_id = est and o.status in ('approved', 'preparing', 'ready') and i.progress = 'queued'
      ) a), '[]'::jsonb));
end $$;

create or replace function private.customer_feed(hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v record;
begin
  select * into v from private.session_of(hash);
  if not found then return null; end if;
  perform private.approve_due(v.establishment_id);
  return jsonb_build_object(
    'calling', exists (select 1 from public.waiter_calls c where c.spot_id = v.spot_id and c.resolved_at is null),
    'rev', md5(coalesce((select string_agg(o.id::text || o.status, ',' order by o.id) from public.orders o where o.session_id = v.session_id), '')
      || (select count(*) from public.waiter_calls c where c.spot_id = v.spot_id and c.resolved_at is null)
      || coalesce(private.customer_tab(hash)::text, '')));
end $$;

revoke execute on function private.assign_tab(), private.tab_totals(uuid), private.close_if_paid(uuid), private.lock_tab(uuid),
  public.add_payment(uuid, text, integer, uuid), public.close_tab(uuid), public.set_tab_service(uuid, boolean),
  public.void_payment(uuid), public.reopen_tab(uuid), public.list_tabs(uuid), private.customer_tab(text), private.request_bill(text) from public;
grant execute on function public.add_payment(uuid, text, integer, uuid), public.close_tab(uuid), public.set_tab_service(uuid, boolean),
  public.void_payment(uuid), public.reopen_tab(uuid), public.list_tabs(uuid) to app_user;
grant execute on function private.customer_tab(text), private.request_bill(text) to app_server;
