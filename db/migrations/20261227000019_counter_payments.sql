-- Recebimento presencial até o disponível e entrega com pendência (RF-06, RF-07, RF-24, RF-29, RF-41, RF-45, RNF-05
-- e CT-06 da SPEC pagamentos-duplicados-mercado-pago). As funções redefinidas mantêm a assinatura, e os bloqueios e
-- códigos novos só valem em `completa`. Só acrescenta funções e campos. Voltar o app: nada a desfazer; com a chave em
-- `online` ou `desligada`, valem as regras anteriores, e a equipe volta a poder receber valor reservado.

create function private.protection_level(est uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.level from public.payment_protection p where p.establishment_id = est), 'desligada')
$$;

-- Saldo por estorno: o que voltou a ser devido por devolução. Na comanda encerrada, é a parte ainda pendente do que o
-- estorno lançou na pendência.
create function private.refund_balance(target uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce((select case when t.status = 'open' then least(t.refund_due_cents, greatest(0, v.total - v.paid))
      else least((select coalesce(sum(m.cents), 0)::integer from public.tab_debt_moves m
        where m.tab_id = t.id and m.kind = 'refunded'), s.pending) end
    from public.tabs t
    cross join lateral private.tab_totals(t.id) v
    cross join lateral private.debt_split(t.id, greatest(0, v.total - v.paid)) s
    where t.id = target), 0)
$$;

-- Igual à anterior, com o limite pelo disponível em `completa`.
create or replace function public.add_payment(target uuid, pay_method text, cents integer, key uuid, payer uuid DEFAULT NULL::uuid, received integer DEFAULT NULL::integer)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare t public.tabs := private.lock_tab(target); v record;
begin
  if t.id is null then return 'forbidden'; end if;
  if exists (select 1 from public.payments p where p.tab_id = target and p.request_key = key) then return 'ok'; end if;
  if t.status <> 'open' then return 'stale'; end if;
  select * into v from private.tab_totals(target);
  if cents is null or cents <= 0 or cents > v.total - v.paid or pay_method not in ('cash', 'card', 'pix') then return 'bad'; end if;
  if received is not null and (pay_method <> 'cash' or received < cents or received > 100000000) then return 'bad'; end if;
  if payer is not null and payer not in (select p.session_id from private.tab_people(target) p) then return 'bad'; end if;
  -- Em `completa`, o que está reservado por cobrança sem resultado não é recebido por ninguém (RF-06). O nível e a
  -- reserva são lidos depois da trava da comanda.
  if private.protection_level(t.establishment_id) = 'completa'
    and cents > (select m.available from private.tab_money(target) m) then return 'bad'; end if;
  insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by, payer_id, received_cents)
  values (t.establishment_id, target, pay_method, cents, key, private.uid(), payer, received);
  update public.customer_sessions set cash_for_cents = null, wants_card = false, wants_cents = null where id = payer;
  return case when private.close_if_paid(target) then 'closed' else 'ok' end;
end $function$;

-- Igual à anterior, com a recusa `reserved` em `completa`.
create or replace function public.pdv_sale(est uuid, key uuid, items jsonb, order_note text, target uuid, place text, pay_method text, cents integer, handed boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  o public.orders; t public.tabs; v record; label text := btrim(place); percent integer;
  subtotal integer; amount integer; due integer; done boolean := false;
begin
  if not private.has_role(est, 'owner', 'manager', 'cashier')
    -- O garçom só lança para o preparo, na conta de uma mesa: não recebe, não vende no balcão nem marca como entregue.
    and not (private.has_role(est, 'waiter') and pay_method is null and target is not null and handed is false) then
    return jsonb_build_object('error', 'forbidden'); end if;
  if key is null or jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items) not between 1 and 30
    or (pay_method is not null and pay_method not in ('cash', 'pix', 'credit', 'debit')) or (pay_method is null and target is null)
    or (target is null and (label is null or char_length(label) not between 1 and 40)) then
    return jsonb_build_object('error', 'invalid');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(key::text, 3));
  select * into o from public.orders x where x.establishment_id = est and x.idempotency_key = key and x.created_by is not null;
  if found then
    return jsonb_build_object('number', o.number, 'cents', cents, 'closed', (select x.status = 'closed' from public.tabs x where x.id = o.tab_id));
  end if;
  if pay_method is not null and not exists (select 1 from public.cash_sessions c where c.establishment_id = est and c.closed_at is null) then
    return jsonb_build_object('error', 'cash_closed');
  end if;

  if target is not null then
    perform private.lock_floor(est);
    select 'Mesa ' || p.label || ' (' || s.name || ')' into label
      from public.spots p join public.sectors s on s.id = p.sector_id where p.id = target and p.establishment_id = est and p.active;
    if label is null then return jsonb_build_object('error', 'gone'); end if;
    while t.id is null loop
      insert into public.tabs (establishment_id, spot_id, spot_name) values (est, target, label)
        on conflict (spot_id) where status = 'open' do nothing;
      select * into t from public.tabs x where x.spot_id = target and x.status = 'open' for update;
    end loop;
    perform private.occupy_spot(target);
  else
    insert into public.tabs (establishment_id, spot_name, service_waived) values (est, label, true) returning * into t;
  end if;

  -- Quem vende já é da equipe: não espera aprovação e vai direto para o preparo.
  insert into public.orders (establishment_id, idempotency_key, number, spot_name, total_cents, note, tab_id, status, created_by, approved_by, approved_at)
  values (est, key, private.next_order_number(est), label, 0, left(btrim(coalesce(order_note, '')), 200), t.id,
    case when handed then 'delivered' else 'preparing' end, private.uid(), private.uid(), now())
  returning * into o;
  subtotal := private.fill_order(o.id, est, items);
  update public.order_items set progress = case when handed then 'delivered' else 'preparing' end,
    ready_at = case when handed then now() end, ready_by = case when handed then private.uid() end,
    delivered_at = case when handed then now() end, delivered_by = case when handed then private.uid() end
  where order_id = o.id;

  select e.service_percent into percent from public.establishments e where e.id = est;
  amount := subtotal + case when t.service_waived then 0 else round(subtotal * percent / 100.0)::integer end;
  if amount is distinct from cents then raise exception 'preco' using errcode = 'PO004'; end if;
  if pay_method is not null then
    select * into v from private.tab_totals(t.id);
    due := least(amount, v.total - v.paid);
    -- A venda é recusada inteira: o app nunca registra menos do que o caixa informou (RF-06). O disponível já conta
    -- o pedido novo.
    if due > 0 and private.protection_level(est) = 'completa'
      and due > (select m.available from private.tab_money(t.id) m) then raise exception 'reservado' using errcode = 'PO005'; end if;
    if due > 0 then
      insert into public.payments (establishment_id, tab_id, method, card_kind, amount_cents, request_key, created_by)
      values (est, t.id, case when pay_method in ('credit', 'debit') then 'card' else pay_method end,
        case when pay_method in ('credit', 'debit') then pay_method end, due, key, private.uid());
    end if;
    done := private.close_if_paid(t.id);
  end if;
  return jsonb_build_object('number', o.number, 'cents', amount, 'closed', done);
exception
  when sqlstate 'PO001' then return jsonb_build_object('error', 'unavailable_item');
  when sqlstate 'PO003' then return jsonb_build_object('error', 'doneness');
  when sqlstate 'PO004' then return jsonb_build_object('error', 'price');
  when sqlstate 'PO005' then return jsonb_build_object('error', 'reserved');
  when invalid_text_representation or numeric_value_out_of_range then return jsonb_build_object('error', 'invalid');
end $function$;

-- Igual à anterior, com `pending_online` em `completa`.
create or replace function public.delivery_step(target uuid, step text, courier uuid default null, pay_method text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare o public.orders := private.lock_order(target); d public.deliveries; me uuid := private.uid(); staff boolean; v record;
begin
  if o.id is null then return 'forbidden'; end if;
  staff := private.has_role(o.establishment_id, 'owner', 'manager', 'cashier', 'waiter');
  if not staff and not private.has_role(o.establishment_id, 'courier') then return 'forbidden'; end if;
  select * into d from public.deliveries where order_id = target for update;
  if not found then return 'forbidden'; end if;

  if step = 'take' then
    courier := coalesce(courier, me);
    if courier <> me and not (staff and exists (select 1 from public.memberships m
      where m.establishment_id = o.establishment_id and m.user_id = courier and m.role = 'courier')) then return 'forbidden'; end if;
    if d.status <> 'waiting' or o.status <> 'ready' then return 'stale'; end if;
    update public.deliveries set status = 'out', courier_id = courier, left_at = now() where order_id = target;
    return 'ok';
  end if;

  if step not in ('back', 'done') or step is null then return 'bad'; end if;
  if not staff and d.courier_id is distinct from me then return 'forbidden'; end if;
  if d.status <> 'out' then return 'stale'; end if;
  if step = 'back' then
    update public.deliveries set status = 'waiting', courier_id = null, left_at = null,
      courier_lat = null, courier_lng = null, courier_accuracy_m = null, courier_seen_at = null where order_id = target;
    return 'ok';
  end if;

  perform 1 from public.tabs where id = o.tab_id for update;
  -- Em `completa`, a entrega espera a cobrança online; a saída é `deliver_with_debt` (RF-29).
  if private.protection_level(o.establishment_id) = 'completa' and exists (select 1 from public.online_charges c
      where c.tab_id = o.tab_id and c.status in ('creating', 'pending')) then return 'pending_online'; end if;
  select * into v from private.tab_totals(o.tab_id);
  if v.total > v.paid then
    if pay_method is null or pay_method not in ('cash', 'card', 'pix') then return 'unpaid'; end if;
    insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by)
    values (o.establishment_id, o.tab_id, pay_method, v.total - v.paid, target, me);
    perform private.close_if_paid(o.tab_id);
  end if;
  update public.order_items set progress = 'delivered', delivered_at = now(), delivered_by = d.courier_id where order_id = target;
  perform private.sync_order(target);
  return 'ok';
end $$;

-- As 2 leituras são iguais às anteriores, mais `level` e `refundDue`.
create or replace function public.pdv_view(est uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'servicePercent', e.service_percent,
    'level', private.protection_level(est),
    'menu', private.sale_menu(est),
    'spots', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', 'Mesa ' || p.label, 'sector', s.name,
        'status', case when t.id is not null then 'open' else coalesce(p.hold, 'free') end, 'waived', coalesce(t.service_waived, false),
        'refundDue', private.refund_balance(t.id))
          || private.online_notice(t.id, private.has_role(est, 'owner', 'manager'))
        order by s.created_at, length(p.label), p.label)
      from public.spots p join public.sectors s on s.id = p.sector_id
      left join public.tabs t on t.spot_id = p.id and t.status = 'open'
      where p.establishment_id = est and p.active), '[]'::jsonb))
  from public.establishments e where e.id = est and private.has_role(est, 'owner', 'manager', 'cashier', 'waiter')
$function$;

create or replace function public.delivery_board(est uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with me as (select private.role_in(est) as role, private.uid() as id),
  rows as (
    select o.id, o.number, o.status as order_status, o.note, o.total_cents, o.created_at, o.session_id, o.tab_id, d.status, d.address, d.reference,
      d.lat, d.lng, d.fee_cents, d.pay, d.change_for_cents, d.courier_id, d.left_at, d.done_at, d.courier_lat, d.courier_lng, d.courier_accuracy_m, d.courier_seen_at,
      me.role = 'courier' as mine_only, d.courier_id = me.id as mine
    from me join public.deliveries d on d.establishment_id = est join public.orders o on o.id = d.order_id
    where me.role in ('owner', 'manager', 'cashier', 'waiter', 'courier') and d.created_at > now() - interval '1 day')
  select case when (select role from me) in ('owner', 'manager', 'cashier', 'waiter', 'courier') then jsonb_build_object(
    'level', private.protection_level(est),
    'point', (select case when e.lat is not null then jsonb_build_object('lat', e.lat, 'lng', e.lng) end from public.establishments e where e.id = est),
    'couriers', case when (select role from me) <> 'courier' then coalesce((select jsonb_agg(jsonb_build_object('id', m.user_id, 'name', f.username) order by f.username)
      from public.memberships m join public.profiles f on f.user_id = m.user_id where m.establishment_id = est and m.role = 'courier'), '[]'::jsonb) else '[]'::jsonb end,
    'preparing', (select count(*) from rows r where not r.mine_only and r.status = 'waiting' and r.order_status <> 'ready'),
    'deliveries', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'number', r.number, 'status', r.status, 'note', r.note,
        'time', to_char(r.created_at at time zone 'America/Bahia', 'HH24:MI'), 'leftAt', to_char(r.left_at at time zone 'America/Bahia', 'HH24:MI'),
        'doneAt', to_char(r.done_at at time zone 'America/Bahia', 'HH24:MI'),
        'customer', c.customer_name, 'whatsapp', case when not r.mine_only or (r.mine and r.status = 'out') then c.customer_whatsapp end,
        'address', r.address, 'reference', r.reference, 'to', case when r.lat is not null then jsonb_build_object('lat', r.lat, 'lng', r.lng) end,
        'totalCents', r.total_cents, 'due', greatest(0, v.total - v.paid), 'refundDue', private.refund_balance(r.tab_id), 'pay', r.pay, 'changeFor', r.change_for_cents,
        'mine', coalesce(r.mine, false), 'courier', (select f.username from public.profiles f where f.user_id = r.courier_id),
        'position', case when r.courier_seen_at is not null then jsonb_build_object('lat', r.courier_lat, 'lng', r.courier_lng,
          'seconds', extract(epoch from now() - r.courier_seen_at)::integer) end,
        'items', (select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity, 'doneness', i.doneness,
            'options', (select coalesce(jsonb_agg(x->>'name'), '[]'::jsonb) from jsonb_array_elements(i.options) x)) order by i.product_name, i.id)
          from public.order_items i where i.order_id = r.id))
          || private.online_notice(r.tab_id, (select role from me) in ('owner', 'manager')) order by r.created_at)
      from rows r left join public.customer_sessions c on c.id = r.session_id cross join lateral private.tab_totals(r.tab_id) v
      where (r.status = 'waiting' and r.order_status = 'ready') or (r.status in ('out', 'done') and (not r.mine_only or r.mine))), '[]'::jsonb)) end
$function$;

-- Conclui a entrega sem receber na porta, por dono ou gerente: o que falta fica como pendência na comanda original.
-- Vale em qualquer nível. A cobrança segue em conciliação.
create function public.deliver_with_debt(target uuid, why text, evidence text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders := private.lock_order(target);
  d public.deliveries;
  t public.tabs;
  note text := nullif(btrim(evidence), '');
  previous jsonb;
  following jsonb;
  owed integer;
  debt uuid;
begin
  if o.id is null or not private.has_role(o.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  select * into d from public.deliveries where order_id = target for update;
  if not found then return 'forbidden'; end if;
  select * into t from public.tabs where id = o.tab_id for update;
  -- O papel é lido de novo depois das travas.
  if not private.has_role(o.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  if d.status <> 'out' or (private.refund_balance(t.id) = 0 and not exists (select 1 from public.online_charges c
      where c.tab_id = t.id and c.status in ('creating', 'pending'))) then return 'stale'; end if;
  if private.safe_text(why) is null or (note is not null and private.safe_text(note) is null) then return 'bad'; end if;
  note := private.safe_text(note);
  select to_jsonb(m) into previous from private.tab_money(t.id) m;
  select greatest(0, v.total - v.paid) into owed from private.tab_totals(t.id) v;

  if owed = 0 then
    perform private.close_if_paid(t.id);
  -- A comanda que o estorno já deixou com pendência continua com a mesma.
  elsif not exists (select 1 from public.tab_debts x where x.tab_id = t.id) then
    update public.tabs x set status = 'closed', closed_at = now(), closed_by = private.uid(),
      service_percent = e.service_percent, bill_requested_at = null, refund_due_cents = 0
    from public.establishments e where x.id = t.id and x.status = 'open' and e.id = x.establishment_id;
    insert into public.tab_debts (establishment_id, tab_id) values (t.establishment_id, t.id) returning id into debt;
    insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, charge_ids, actor_id, actor_role, reason, evidence)
    values (t.establishment_id, debt, t.id, 'released', owed,
      array(select c.id from public.online_charges c where c.tab_id = t.id and c.status in ('creating', 'pending') order by c.created_at, c.id),
      private.uid(), private.role_in(t.establishment_id), private.safe_text(why), note);
  end if;

  update public.order_items set progress = 'delivered', delivered_at = now(), delivered_by = d.courier_id where order_id = target;
  perform private.sync_order(target);
  select to_jsonb(m) into following from private.tab_money(t.id) m;
  insert into public.money_actions (establishment_id, tab_id, action, actor_id, actor_role, reason, evidence, cents, values_before, values_after)
  values (t.establishment_id, t.id, 'delivery.with_debt', private.uid(), private.role_in(t.establishment_id),
    private.safe_text(why), note, owed, previous, following);
  return 'ok';
end $$;

revoke execute on function private.protection_level(uuid), private.refund_balance(uuid),
  public.deliver_with_debt(uuid, text, text) from public;
grant execute on function public.deliver_with_debt(uuid, text, text) to app_user;
