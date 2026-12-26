-- Categorias com ordem, emoji e liga/desliga; cancelamento pedido pelo cliente; parte de cada pessoa na conta; troco.
-- A versão anterior do app continua funcionando depois desta migração.

-- As consultas daqui são curtas, e compilar cada uma (JIT) custava mais de meio segundo na conta da mesa.
do $$ begin
  execute format('alter database %I set jit = off', current_database());
end $$;

-- 999: a categoria nova entra no fim. Mover uma renumera todas.
alter table public.categories
  add column emoji text not null default '' check (char_length(emoji) <= 16),
  add column position integer not null default 999,
  add column active boolean not null default true,
  add column station text not null default 'kitchen' check (station in ('kitchen', 'bar'));
-- Quem prepara passa a ser sugerido pela categoria. Nas que já existem, vale o que a maioria dos itens usa.
update public.categories c set station = 'bar'
  where (select count(*) filter (where p.station = 'bar') * 2 > count(*) from public.products p where p.category_id = c.id);
grant insert (emoji, station), update (emoji, station, active, position) on public.categories to app_user;

create table public.cancel_requests (
  order_id uuid primary key references public.orders (id) on delete cascade,
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  reason text not null check (reason in ('mistake', 'late', 'gave_up')),
  status text not null default 'waiting' check (status in ('waiting', 'approved', 'refused')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid
);
create index cancel_requests_waiting on public.cancel_requests (establishment_id) where status = 'waiting';

-- Quem paga cada item. Sem linhas aqui, o item é de quem pediu. `amount_cents` nulo divide o que sobra por igual.
create table public.item_shares (
  item_id uuid not null references public.order_items (id) on delete cascade,
  session_id uuid not null references public.customer_sessions (id) on delete cascade,
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  amount_cents integer check (amount_cents >= 0),
  primary key (item_id, session_id)
);
create index item_shares_establishment on public.item_shares (establishment_id);
create index item_shares_session on public.item_shares (session_id);

do $$
declare t text;
begin
  foreach t in array array['cancel_requests', 'item_shares'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public', t);
    execute format('create policy owner_functions on public.%I to %I using (true) with check (true)', t, current_user);
  end loop;
end $$;

-- De quem foi o pagamento, quando a pessoa pagou a parte dela, e quanto ela deu em dinheiro.
alter table public.payments
  add column payer_id uuid references public.customer_sessions (id) on delete set null,
  add column received_cents integer,
  add constraint payments_received check (received_cents is null or (method = 'cash' and received_cents >= amount_cents));
create index payments_payer on public.payments (payer_id);
-- Vai pagar em dinheiro: 0 é sem troco, nulo é que não pediu.
alter table public.customer_sessions add column cash_for_cents integer check (cash_for_cents between 0 and 100000000);

-- Categoria desligada some da venda: cardápio da mesa, do delivery e do PDV.

create or replace function private.sale_menu(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'emoji', c.emoji, 'products', (
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'description', p.description, 'priceCents', p.price_cents, 'asksDoneness', p.asks_doneness, 'station', p.station,
        'image', (select i.id from public.product_images i where i.product_id = p.id),
        'options', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'priceCents', o.price_cents) order by o.name, o.id)
          from public.product_options o where o.product_id = p.id), '[]'::jsonb)) order by p.name, p.id)
      from public.products p where p.category_id = c.id and p.available)) order by c.position, c.created_at, c.id), '[]'::jsonb)
  from public.categories c where c.establishment_id = est and c.active
    and exists (select 1 from public.products p where p.category_id = c.id and p.available)
$$;

create or replace function private.fill_order(target uuid, est uuid, items jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare item jsonb; product public.products; chosen jsonb; wanted uuid[]; qty integer; extra integer; total integer := 0; point text;
begin
  for item in select * from jsonb_array_elements(items) loop
    qty := (item->>'quantity')::integer;
    select * into product from public.products p
    where p.id = (item->>'productId')::uuid and p.establishment_id = est and p.available
      and exists (select 1 from public.categories c where c.id = p.category_id and c.active);
    wanted := array(select distinct value::uuid from jsonb_array_elements_text(coalesce(item->'optionIds', '[]')));
    select coalesce(jsonb_agg(jsonb_build_object('name', o.name, 'priceCents', o.price_cents) order by o.name), '[]'),
           coalesce(sum(o.price_cents), 0)
      into chosen, extra from public.product_options o where o.product_id = product.id and o.id = any (wanted);
    if product.id is null or qty is null or qty not between 1 and 20 or jsonb_array_length(chosen) <> cardinality(wanted) then
      raise exception 'indisponivel' using errcode = 'PO001';
    end if;
    point := case when product.asks_doneness then item->>'doneness' end;
    if product.asks_doneness and (point = any (private.doneness_points())) is not true then
      raise exception 'ponto' using errcode = 'PO003';
    end if;
    insert into public.order_items (establishment_id, order_id, product_id, product_name, station, unit_price_cents, quantity, options, doneness)
    values (est, target, product.id, product.name, product.station, product.price_cents + extra, qty, chosen, point);
    total := total + (product.price_cents + extra) * qty;
  end loop;
  update public.orders set total_cents = total where id = target;
  return total;
end $$;

-- Quanto cada pessoa deve de cada item da comanda. A soma das partes é sempre o preço do item.
create function private.tab_shares(target uuid) returns table (item_id uuid, session_id uuid, cents integer, fixed boolean)
language sql stable security definer set search_path = '' as $$
  with items as (
    select i.id, i.unit_price_cents * i.quantity as cents, o.session_id as asked_by
    from public.orders o join public.order_items i on i.order_id = o.id where o.tab_id = target and o.status <> 'cancelled'),
  rows as (
    select i.id, i.cents, s.session_id, s.amount_cents from items i join public.item_shares s on s.item_id = i.id
    union all
    select i.id, i.cents, i.asked_by, null from items i
      where i.asked_by is not null and not exists (select 1 from public.item_shares s where s.item_id = i.id)),
  split as (
    select r.*, count(*) filter (where r.amount_cents is null) over w as equals, r.cents - coalesce(sum(r.amount_cents) over w, 0) as rest,
      row_number() over (partition by r.id, r.amount_cents is null order by r.session_id) as pos
    from rows r window w as (partition by r.id))
  select s.id, s.session_id, coalesce(s.amount_cents, (s.rest / s.equals + case when s.pos <= s.rest % s.equals then 1 else 0 end)::integer), s.amount_cents is not null
  from split s
$$;

-- As pessoas da mesa. A taxa segue o consumo de cada uma, sem sobrar nem faltar centavo.
create function private.tab_people(target uuid)
  returns table (session_id uuid, name text, cents integer, service integer, paid integer, due integer, cash_for integer)
language sql stable security definer set search_path = '' as $$
  with t as (select x.*, v.subtotal, v.service, greatest(0, v.total - v.paid) as left_cents
      from public.tabs x cross join lateral private.tab_totals(x.id) v where x.id = target and x.spot_id is not null),
  shares as (select s.session_id, sum(s.cents)::bigint as cents from private.tab_shares(target) s group by s.session_id),
  people as (
    select c.id, c.customer_name, c.cash_for_cents, coalesce(s.cents, 0) as cents
    from t join public.customer_sessions c on c.establishment_id = t.establishment_id left join shares s on s.session_id = c.id
    where s.session_id is not null or (t.status = 'open' and c.spot_id = t.spot_id and c.expires_at > now() and c.customer_name is not null)),
  running as (select p.*, sum(p.cents) over (order by p.id) as upto from people p),
  owed as (
    select r.*, case when t.subtotal = 0 then 0 else
        round(t.service * r.upto::numeric / t.subtotal) - round(t.service * (r.upto - r.cents)::numeric / t.subtotal) end::integer as fee,
      (select coalesce(sum(p.amount_cents), 0)::integer from public.payments p where p.tab_id = target and p.payer_id = r.id and p.voided_at is null) as paid
    from running r cross join t)
  select o.id, coalesce(o.customer_name, 'Cliente'), o.cents::integer, o.fee, o.paid,
    least(greatest(0, o.cents + o.fee - o.paid), t.left_cents)::integer, o.cash_for_cents
  from owed o cross join t
$$;

-- Com alguém já pagando, mudar a divisão mexeria na conta de quem pagou.
create function private.split_locked(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.payments p where p.tab_id = target and p.voided_at is null)
    or exists (select 1 from public.online_charges c where c.tab_id = target and c.status in ('creating', 'pending') and c.created_at > now() - interval '10 minutes')
$$;

-- `people` vazio: cada um paga o que pediu. Com gente: tudo por igual entre elas, e uma só paga tudo.
create function public.split_tab(target uuid, people uuid[]) returns text
language plpgsql security definer set search_path = '' as $$
declare t public.tabs := private.lock_tab(target);
begin
  if t.id is null then return 'forbidden'; end if;
  if t.status <> 'open' then return 'stale'; end if;
  if private.split_locked(target) then return 'locked'; end if;
  if people is null or cardinality(people) > 50 or exists (
    select 1 from unnest(people) x where x is null or x not in (select p.session_id from private.tab_people(target) p)) then return 'bad'; end if;
  delete from public.item_shares s using public.order_items i, public.orders o where i.id = s.item_id and o.id = i.order_id and o.tab_id = target;
  insert into public.item_shares (item_id, session_id, establishment_id)
    select i.id, x.id, t.establishment_id from public.orders o join public.order_items i on i.order_id = o.id
    cross join (select distinct unnest(people) as id) x where o.tab_id = target and o.status <> 'cancelled';
  return 'ok';
end $$;

-- `shares`: [{"id": pessoa, "cents": valor ou null}]. Quem tem valor paga o valor; o resto é dividido por igual.
create function public.split_item(target uuid, shares jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare t public.tabs; i record; chosen record;
begin
  select x.id, x.establishment_id, x.unit_price_cents * x.quantity as cents, o.tab_id, o.status into i
    from public.order_items x join public.orders o on o.id = x.order_id where x.id = target;
  if not found then return 'forbidden'; end if;
  t := private.lock_tab(i.tab_id);
  if t.id is null then return 'forbidden'; end if;
  if t.status <> 'open' or i.status = 'cancelled' then return 'stale'; end if;
  if private.split_locked(t.id) then return 'locked'; end if;
  if jsonb_typeof(shares) is distinct from 'array' or jsonb_array_length(shares) not between 1 and 50 then return 'bad'; end if;
  select count(*) as people, count(distinct s.id) as different, count(s.cents) as fixed, coalesce(sum(s.cents), 0) as total,
      bool_and(coalesce(s.cents, 0) >= 0 and s.id in (select p.session_id from private.tab_people(t.id) p)) as valid
    into chosen from jsonb_to_recordset(shares) as s (id uuid, cents integer);
  if chosen.valid is not true or chosen.people <> chosen.different or chosen.total > i.cents
    or (chosen.fixed = chosen.people and chosen.total <> i.cents) then return 'bad'; end if;
  delete from public.item_shares where item_id = target;
  insert into public.item_shares (item_id, session_id, establishment_id, amount_cents)
    select target, s.id, t.establishment_id, s.cents from jsonb_to_recordset(shares) as s (id uuid, cents integer);
  return 'ok';
exception when invalid_text_representation or numeric_value_out_of_range then return 'bad';
end $$;

-- As versões com menos parâmetros saem: com valores padrão, quem chamava antes continua chamando igual.
drop function public.add_payment(uuid, text, integer, uuid);

create function public.add_payment(target uuid, pay_method text, cents integer, key uuid, payer uuid default null, received integer default null) returns text
language plpgsql security definer set search_path = '' as $$
declare t public.tabs := private.lock_tab(target); v record;
begin
  if t.id is null then return 'forbidden'; end if;
  if exists (select 1 from public.payments p where p.tab_id = target and p.request_key = key) then return 'ok'; end if;
  if t.status <> 'open' then return 'stale'; end if;
  select * into v from private.tab_totals(target);
  if cents is null or cents <= 0 or cents > v.total - v.paid or pay_method not in ('cash', 'card', 'pix') then return 'bad'; end if;
  if received is not null and (pay_method <> 'cash' or received < cents or received > 100000000) then return 'bad'; end if;
  if payer is not null and payer not in (select p.session_id from private.tab_people(target) p) then return 'bad'; end if;
  insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by, payer_id, received_cents)
  values (t.establishment_id, target, pay_method, cents, key, private.uid(), payer, received);
  update public.customer_sessions set cash_for_cents = null where id = payer;
  return case when private.close_if_paid(target) then 'closed' else 'ok' end;
end $$;

drop function private.request_bill(text);

create function private.request_bill(hash text, cash_for integer default null) returns text
language plpgsql security definer set search_path = '' as $$
declare v record;
begin
  select * into v from private.session_of(hash);
  if not found then return 'session'; end if;
  if cash_for is not null and cash_for not between 0 and 100000000 then return 'bad'; end if;
  update public.customer_sessions set cash_for_cents = cash_for where id = v.session_id and cash_for is not null;
  update public.tabs set bill_requested_at = coalesce(bill_requested_at, now()) where spot_id = v.spot_id and status = 'open';
  return 'ok';
end $$;

create or replace function private.charge_paid(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.online_charges;
begin
  select * into c from public.online_charges where id = target;
  if not found then return; end if;
  -- Mesma ordem de travas de quem recebe na mão: primeiro a comanda.
  perform 1 from public.tabs where id = c.tab_id for update;
  update public.online_charges set status = 'paid' where id = target and status <> 'paid';
  if not found then return; end if;
  insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, charge_id, payer_id)
  values (c.establishment_id, c.tab_id, c.kind, c.amount_cents, c.id, c.id, c.session_id);
  if exists (select 1 from public.tabs where id = c.tab_id and status = 'open') then perform private.close_if_paid(c.tab_id); end if;
end $$;

-- `parts` 0: só a parte desta pessoa.
create or replace function private.start_charge(hash text, parts integer, pay_kind text, target uuid DEFAULT NULL::uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s record; t public.tabs; v record; others integer; cents integer; c public.online_charges;
begin
  if pay_kind not in ('pix', 'card') or pay_kind is null then raise exception 'meio de pagamento inválido'; end if;
  if target is null then
    select x.session_id, x.establishment_id, x.spot_id, null::uuid as tab_id into s from private.session_of(hash) x;
  else
    select g.id as session_id, g.establishment_id, null::uuid as spot_id, o.tab_id into s from public.customer_sessions g
      join public.establishments e on e.id = g.establishment_id and e.status = 'active'
      join public.orders o on o.session_id = g.id and o.id = target join public.deliveries d on d.order_id = o.id
      where g.token_hash = hash and g.spot_id is null and g.expires_at > now();
  end if;
  if not found then return jsonb_build_object('error', 'session'); end if;
  if not exists (select 1 from public.payment_accounts where establishment_id = s.establishment_id) then
    return jsonb_build_object('error', 'off');
  end if;
  select * into t from public.tabs where (spot_id = s.spot_id or id = s.tab_id) and status = 'open' for update;
  if not found then return jsonb_build_object('error', 'paid'); end if;
  select * into v from private.tab_totals(t.id);
  if v.total <= v.paid then return jsonb_build_object('error', 'paid'); end if;
  -- O que outra pessoa do mesmo local está pagando agora não é cobrado de novo.
  select coalesce(sum(x.amount_cents), 0) into others from public.online_charges x
    where x.tab_id = t.id and x.status in ('creating', 'pending') and x.session_id is distinct from s.session_id
      and x.created_at > now() - interval '10 minutes';
  cents := least(case when parts = 0 then coalesce((select p.due from private.tab_people(t.id) p where p.session_id = s.session_id), 0)
    else ceil((v.total - v.paid)::numeric / greatest(1, least(coalesce(parts, 1), 10)))::integer end, v.total - v.paid - others);
  if cents <= 0 then return jsonb_build_object('error', 'waiting'); end if;
  select * into c from public.online_charges x where x.tab_id = t.id and x.session_id = s.session_id
    and x.kind = pay_kind and x.status = 'pending' and x.amount_cents = cents and x.expires_at > now() + interval '2 minutes' limit 1;
  if found then return jsonb_build_object('id', c.id, 'establishment', t.establishment_id, 'cents', cents, 'ready', true, 'url', c.checkout_url); end if;
  if (select count(*) from public.online_charges x where x.tab_id = t.id and x.created_at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('error', 'too_many');
  end if;
  insert into public.online_charges (establishment_id, tab_id, session_id, amount_cents, kind)
  values (t.establishment_id, t.id, s.session_id, cents, pay_kind) returning * into c;
  return jsonb_build_object('id', c.id, 'establishment', c.establishment_id, 'cents', cents, 'ready', false);
end $$;

create or replace function private.customer_tab(hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('billRequested', t.bill_requested_at is not null,
    'subtotal', v.subtotal, 'service', v.service, 'total', v.total, 'paid', v.paid,
    'pix', exists (select 1 from public.payment_accounts a where a.establishment_id = t.establishment_id),
    'people', (select count(*) from private.tab_people(t.id) p where p.cents > 0),
    'cashFor', (select c.cash_for_cents from public.customer_sessions c where c.id = s.session_id),
    'mine', (select jsonb_build_object('subtotal', p.cents, 'service', p.service, 'paid', p.paid, 'due', p.due) from private.tab_people(t.id) p where p.session_id = s.session_id),
    'items', coalesce((select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity, 'cents', x.cents, 'whole', i.unit_price_cents * i.quantity)
        order by o.number, i.product_name, i.id)
      from private.tab_shares(t.id) x join public.order_items i on i.id = x.item_id join public.orders o on o.id = i.order_id where x.session_id = s.session_id), '[]'::jsonb),
    'charge', (select jsonb_build_object('kind', c.kind, 'code', c.qr_code, 'url', c.checkout_url, 'cents', c.amount_cents) from public.online_charges c
      where c.tab_id = t.id and c.session_id = s.session_id and c.status = 'pending' and c.expires_at > now()
      order by c.created_at desc limit 1))
  from private.session_of(hash) s
  join public.tabs t on t.spot_id = s.spot_id and t.status = 'open'
  cross join lateral private.tab_totals(t.id) v
$$;

-- O cliente pede para cancelar. Sem ninguém preparando e sem dinheiro no meio, cancela na hora; senão a equipe decide.
create function private.ask_cancel(hash text, target uuid, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare o public.orders; free boolean;
begin
  if why is null or why not in ('mistake', 'late', 'gave_up') then return 'bad'; end if;
  select x.* into o from public.orders x join public.customer_sessions c on c.id = x.session_id
    join public.establishments e on e.id = x.establishment_id and e.status = 'active'
    where x.id = target and c.token_hash = hash and c.expires_at > now();
  if not found then return 'session'; end if;
  perform private.approve_due(o.establishment_id);
  select * into o from public.orders where id = target for update;
  if o.status in ('delivered', 'cancelled') then return 'stale'; end if;
  if exists (select 1 from public.cancel_requests r where r.order_id = target) then return 'ok'; end if;
  if exists (select 1 from public.deliveries d where d.order_id = target and d.status <> 'waiting') then return 'out'; end if;
  perform 1 from public.tabs where id = o.tab_id for update;
  free := o.status = 'pending' and not private.split_locked(o.tab_id);
  insert into public.cancel_requests (order_id, establishment_id, reason, status, decided_at)
    values (target, o.establishment_id, why, case when free then 'approved' else 'waiting' end, case when free then now() end);
  if not free then return 'ok'; end if;
  update public.orders set status = 'cancelled' where id = target;
  return 'cancelled';
end $$;

create function public.decide_cancel(target uuid, approve boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare o public.orders := private.lock_order(target);
begin
  if o.id is null or approve is null or not private.has_role(o.establishment_id, 'owner', 'manager', 'waiter') then return 'forbidden'; end if;
  if o.status in ('delivered', 'cancelled') then return 'stale'; end if;
  update public.cancel_requests set status = case when approve then 'approved' else 'refused' end, decided_at = now(), decided_by = private.uid()
    where order_id = target and status = 'waiting';
  if not found then return 'stale'; end if;
  if approve then update public.orders set status = 'cancelled' where id = target; end if;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (o.establishment_id, private.uid(), case when approve then 'order.cancelled' else 'order.cancel_refused' end, jsonb_build_object('order_id', target, 'number', o.number, 'asked', true));
  return 'ok';
end $$;

create or replace function private.customer_view(hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'sessionId', v.session_id, 'spotId', v.spot_id, 'establishment', v.establishment_name, 'spot', v.spot_name,
    'identified', (select c.customer_name is not null and c.customer_whatsapp is not null from public.customer_sessions c where c.id = v.session_id),
    'open', private.is_open(v.establishment_id), 'opens', private.next_opening(v.establishment_id),
    'about', private.about(v.establishment_id),
    'menu', private.sale_menu(v.establishment_id),
    'orders', coalesce((select jsonb_agg(jsonb_build_object(
        'id', o.id, 'number', o.number, 'status', o.status, 'totalCents', o.total_cents,
        'cancel', (select r.status from public.cancel_requests r where r.order_id = o.id),
        'items', (select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity) order by i.product_name, i.id)
          from public.order_items i where i.order_id = o.id)) order by o.number desc)
      from public.orders o where o.session_id = v.session_id), '[]'::jsonb))
  from private.session_of(hash) v
$$;

create or replace function private.customer_feed(hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v record;
begin
  select * into v from private.session_of(hash);
  if not found then return null; end if;
  perform private.approve_due(v.establishment_id);
  return jsonb_build_object(
    'calling', exists (select 1 from public.waiter_calls c where c.spot_id = v.spot_id and c.resolved_at is null),
    'rev', md5(coalesce((select string_agg(o.id::text || o.status || coalesce((select r.status from public.cancel_requests r where r.order_id = o.id), ''), ',' order by o.id) from public.orders o where o.session_id = v.session_id), '')
      || (select count(*) from public.waiter_calls c where c.spot_id = v.spot_id and c.resolved_at is null)
      || private.is_open(v.establishment_id)::text
      || coalesce(private.customer_tab(hash)::text, '')));
end $$;

create or replace function private.delivery_track(code text, hash text, target uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s record;
begin
  select * into s from private.delivery_session(code, hash);
  if not found then return null; end if;
  perform private.approve_due(s.establishment_id);
  return (select jsonb_build_object('id', o.id, 'number', o.number, 'status', o.status, 'delivery', d.status, 'note', o.note,
      'cancel', (select r.status from public.cancel_requests r where r.order_id = o.id),
      'customer', (select c.customer_name from public.customer_sessions c where c.id = s.session_id),
      'time', to_char(o.created_at at time zone 'America/Bahia', 'DD/MM HH24:MI'),
      'address', d.address, 'reference', d.reference,
      'to', case when d.lat is not null then jsonb_build_object('lat', d.lat, 'lng', d.lng) end,
      'from', case when e.lat is not null then jsonb_build_object('lat', e.lat, 'lng', e.lng) end,
      'courier', case when d.courier_seen_at is not null then jsonb_build_object('lat', d.courier_lat, 'lng', d.courier_lng,
        'seconds', extract(epoch from now() - d.courier_seen_at)::integer) end,
      'leftAt', to_char(d.left_at at time zone 'America/Bahia', 'HH24:MI'), 'doneAt', to_char(d.done_at at time zone 'America/Bahia', 'HH24:MI'),
      'items', (select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity, 'doneness', i.doneness, 'cents', i.unit_price_cents * i.quantity,
          'options', (select coalesce(jsonb_agg(x->>'name'), '[]'::jsonb) from jsonb_array_elements(i.options) x)) order by i.product_name, i.id)
        from public.order_items i where i.order_id = o.id),
      'feeCents', d.fee_cents, 'totalCents', o.total_cents, 'pay', d.pay, 'changeFor', d.change_for_cents,
      'due', greatest(0, v.total - v.paid), 'paid', v.paid,
      'online', exists (select 1 from public.payment_accounts a where a.establishment_id = e.id),
      'charge', (select jsonb_build_object('kind', c.kind, 'code', c.qr_code, 'url', c.checkout_url, 'cents', c.amount_cents) from public.online_charges c
        where c.tab_id = o.tab_id and c.session_id = s.session_id and c.status = 'pending' and c.expires_at > now() order by c.created_at desc limit 1),
      'about', private.about(e.id))
    from public.orders o join public.deliveries d on d.order_id = o.id join public.establishments e on e.id = o.establishment_id
    cross join lateral private.tab_totals(o.tab_id) v
    where o.id = target and o.session_id = s.session_id);
end $$;

create or replace function public.order_board(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', o.id, 'number', o.number, 'spot', o.spot_name, 'status', o.status, 'note', o.note, 'totalCents', o.total_cents,
      'time', to_char(o.created_at at time zone 'America/Bahia', 'DD/MM HH24:MI'),
      'autoAt', case when o.status = 'pending' and e.auto_approve_enabled then
        to_char((o.waiting_since + make_interval(mins => e.auto_approve_minutes)) at time zone 'America/Bahia', 'HH24:MI') end,
      'cancel', (select r.reason from public.cancel_requests r where r.order_id = o.id and r.status = 'waiting' and o.status not in ('delivered', 'cancelled')),
      'customer', (select c.customer_name from public.customer_sessions c where c.id = o.session_id),
      -- O número só vai para quem fala com o cliente.
      'whatsapp', case when private.has_role(est, 'owner', 'manager', 'waiter', 'cashier') then
        (select c.customer_whatsapp from public.customer_sessions c where c.id = o.session_id) end,
      'delivery', (select jsonb_build_object('status', d.status, 'pay', d.pay, 'paid', t.status = 'closed', 'feeCents', d.fee_cents,
          'courier', (select f.username from public.profiles f where f.user_id = d.courier_id),
          'address', case when private.has_role(est, 'owner', 'manager', 'waiter', 'cashier') then concat_ws('. ', nullif(d.address, ''), nullif(d.reference, '')) end)
        from public.deliveries d join public.tabs t on t.id = o.tab_id where d.order_id = o.id),
      -- Quem confirmou só conta como garçom se não for da cozinha nem do bar.
      'waiter', (select f.username from public.profiles f where f.user_id = o.approved_by and not exists (
        select 1 from public.memberships m where m.user_id = f.user_id and m.establishment_id = est and m.role in ('kitchen', 'bar'))),
      'items', (select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.product_name, 'quantity', i.quantity, 'station', i.station,
          'progress', i.progress, 'doneness', i.doneness,
          'options', (select coalesce(jsonb_agg(x->>'name'), '[]'::jsonb) from jsonb_array_elements(i.options) x),
          'readyAt', to_char(i.ready_at at time zone 'America/Bahia', 'HH24:MI'),
          'readyBy', (select f.username from public.profiles f where f.user_id = i.ready_by),
          'deliveredAt', to_char(i.delivered_at at time zone 'America/Bahia', 'HH24:MI'),
          'deliveredBy', (select f.username from public.profiles f where f.user_id = i.delivered_by))
        order by i.product_name, i.id) from public.order_items i where i.order_id = o.id))
    order by o.created_at, o.number), '[]'::jsonb)
  from public.establishments e
  join lateral (
    (select * from public.orders a where a.establishment_id = est and a.status not in ('delivered', 'cancelled'))
    union all
    (select * from public.orders b where b.establishment_id = est and b.status in ('delivered', 'cancelled') order by b.created_at desc limit 30)
  ) o on true
  where e.id = est and private.role_in(est) <> 'courier'
$$;

create or replace function public.list_tabs(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'spot', t.spot_name, 'status', t.status, 'waived', t.service_waived,
      'billRequested', t.bill_requested_at is not null,
      'opened', to_char(t.opened_at at time zone 'America/Bahia', 'HH24:MI'),
      'subtotal', v.subtotal, 'service', v.service, 'total', v.total, 'paid', v.paid,
      'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.product_name, 'quantity', i.quantity,
            'cents', i.unit_price_cents * i.quantity,
            'shares', (select coalesce(jsonb_agg(jsonb_build_object('id', s.session_id, 'cents', s.cents, 'fixed', s.fixed) order by s.session_id), '[]'::jsonb)
              from private.tab_shares(t.id) s where s.item_id = i.id)) order by o.number, i.product_name, i.id)
          from public.orders o join public.order_items i on i.order_id = o.id
          where o.tab_id = t.id and o.status <> 'cancelled'), '[]'::jsonb)
        || coalesce((select jsonb_agg(jsonb_build_object('name', 'Taxa de entrega', 'quantity', 1, 'cents', d.fee_cents))
          from public.orders o join public.deliveries d on d.order_id = o.id where o.tab_id = t.id and o.status <> 'cancelled' and d.fee_cents > 0), '[]'::jsonb),
      'locked', private.split_locked(t.id),
      'people', coalesce((select jsonb_agg(jsonb_build_object('id', p.session_id, 'name', p.name, 'cents', p.cents, 'service', p.service, 'paid', p.paid, 'due', p.due,
            'cashFor', p.cash_for) order by p.name, p.session_id) from private.tab_people(t.id) p), '[]'::jsonb),
      'payments', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'method', p.method, 'cents', p.amount_cents, 'received', p.received_cents,
            'payer', (select c.customer_name from public.customer_sessions c where c.id = p.payer_id), 'online', p.charge_id is not null,
            'by', (select f.username from public.profiles f where f.user_id = p.created_by)) order by p.created_at)
          from public.payments p where p.tab_id = t.id and p.voided_at is null), '[]'::jsonb))
    order by t.status desc, t.bill_requested_at nulls last, t.opened_at), '[]'::jsonb)
  from public.tabs t cross join lateral private.tab_totals(t.id) v
  where t.establishment_id = est and private.has_role(est, 'owner', 'manager', 'cashier', 'waiter')
    and (t.status = 'open' or t.closed_at > now() - interval '12 hours')
$$;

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
        from public.tabs t where t.establishment_id = est and t.opened_at > now() - interval '1 day'), '')
      || coalesce((select string_agg(p.id::text || coalesce(p.hold, ''), ',' order by p.id) from public.spots p where p.establishment_id = est), '')
      || coalesce((select string_agg(w.id::text || w.status || coalesce(w.spot_id::text, ''), ',' order by w.id)
        from public.waitlist_entries w where money and w.establishment_id = est), '')
      || coalesce((select string_agg(d.order_id::text || d.status || coalesce(d.courier_id::text, ''), ',' order by d.order_id)
        from public.deliveries d where d.establishment_id = est and d.created_at > now() - interval '1 day'), '')
      || coalesce((select string_agg(r.order_id::text || r.status, ',' order by r.order_id) from public.cancel_requests r
        where r.establishment_id = est and r.created_at > now() - interval '1 day'), '')
      || coalesce((select string_agg(s.item_id::text || s.session_id || coalesce(s.amount_cents, -1), ',' order by s.item_id, s.session_id)
        from public.tabs t join public.orders o on o.tab_id = t.id join public.order_items i on i.order_id = o.id join public.item_shares s on s.item_id = i.id
        where money and t.establishment_id = est and t.status = 'open'), '')
      || coalesce((select string_agg(c.id::text || coalesce(c.customer_name, '') || coalesce(c.cash_for_cents, -1), ',' order by c.id)
        from public.tabs t join public.customer_sessions c on c.spot_id = t.spot_id and c.expires_at > now()
        where money and t.establishment_id = est and t.status = 'open'), '')),
    'alerts', coalesce((select jsonb_agg(a.key) from (
        select 'novo:' || o.id as key from public.orders o where o.establishment_id = est and o.status = 'pending'
          and (floor or exists (select 1 from public.order_items i where i.order_id = o.id and i.station = mine::text))
        union all
        select 'chamada:' || c.id from public.waiter_calls c where floor and c.establishment_id = est and c.resolved_at is null
        union all
        select 'conta:' || t.id from public.tabs t where money and t.establishment_id = est and t.status = 'open' and t.bill_requested_at is not null
        union all
        select 'dinheiro:' || c.id || ':' || c.cash_for_cents from public.tabs t join public.customer_sessions c on c.spot_id = t.spot_id and c.expires_at > now()
          where money and t.establishment_id = est and t.status = 'open' and c.cash_for_cents is not null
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
      ) a), '[]'::jsonb));
end $$;

revoke execute on function private.tab_shares(uuid), private.tab_people(uuid), private.split_locked(uuid), public.split_tab(uuid, uuid[]), public.split_item(uuid, jsonb),
  public.add_payment(uuid, text, integer, uuid, uuid, integer), private.request_bill(text, integer), private.ask_cancel(text, uuid, text), public.decide_cancel(uuid, boolean) from public;
grant execute on function public.split_tab(uuid, uuid[]), public.split_item(uuid, jsonb), public.add_payment(uuid, text, integer, uuid, uuid, integer),
  public.decide_cancel(uuid, boolean) to app_user;
grant execute on function private.request_bill(text, integer), private.ask_cancel(text, uuid, text) to app_server;
