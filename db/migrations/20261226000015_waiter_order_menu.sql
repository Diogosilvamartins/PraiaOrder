-- Garçom lança pedido direto na mesa; cliente desfaz o chamado; o cardápio pelo link aparece mesmo sem delivery.
-- A versão anterior do app continua funcionando depois desta migração.

CREATE OR REPLACE FUNCTION public.pdv_view(est uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'servicePercent', e.service_percent,
    'menu', private.sale_menu(est),
    'spots', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', 'Mesa ' || p.label, 'sector', s.name,
        'status', case when t.id is not null then 'open' else coalesce(p.hold, 'free') end, 'waived', coalesce(t.service_waived, false))
        order by s.created_at, length(p.label), p.label)
      from public.spots p join public.sectors s on s.id = p.sector_id
      left join public.tabs t on t.spot_id = p.id and t.status = 'open'
      where p.establishment_id = est and p.active), '[]'::jsonb))
  from public.establishments e where e.id = est and private.has_role(est, 'owner', 'manager', 'cashier', 'waiter')
$function$;

CREATE OR REPLACE FUNCTION public.pdv_sale(est uuid, key uuid, items jsonb, order_note text, target uuid, place text, pay_method text, cents integer, handed boolean)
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
  when invalid_text_representation or numeric_value_out_of_range then return jsonb_build_object('error', 'invalid');
end $function$;

-- Sem delivery, o link vira só o cardápio digital: quem recusa o pedido é `place_delivery`.
CREATE OR REPLACE FUNCTION private.delivery_menu(code text, hash text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object('about', private.about(e.id), 'enabled', e.delivery_enabled, 'open', private.is_open(e.id), 'opens', private.next_opening(e.id),
    'feeCents', e.delivery_fee_cents, 'radius', e.delivery_radius_m,
    'point', case when e.lat is not null then jsonb_build_object('lat', e.lat, 'lng', e.lng) end,
    'online', exists (select 1 from public.payment_accounts a where a.establishment_id = e.id),
    'menu', private.sale_menu(e.id),
    'orders', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'number', o.number, 'status', o.status, 'delivery', d.status) order by o.created_at desc)
      from private.delivery_session(code, hash) s join public.orders o on o.session_id = s.session_id join public.deliveries d on d.order_id = o.id), '[]'::jsonb))
  from public.establishments e where e.queue_code = code and e.status = 'active'
$function$;

-- Horário do pedido e valor de cada item, para a aba Pedidos.
CREATE OR REPLACE FUNCTION private.customer_view(hash text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'sessionId', v.session_id, 'spotId', v.spot_id, 'establishment', v.establishment_name, 'spot', v.spot_name,
    'identified', (select c.customer_name is not null and c.customer_whatsapp is not null from public.customer_sessions c where c.id = v.session_id),
    'open', private.is_open(v.establishment_id), 'opens', private.next_opening(v.establishment_id),
    'about', private.about(v.establishment_id),
    'menu', private.sale_menu(v.establishment_id),
    'orders', coalesce((select jsonb_agg(jsonb_build_object(
        'id', o.id, 'number', o.number, 'status', o.status, 'totalCents', o.total_cents,
        'time', to_char(o.created_at at time zone 'America/Bahia', 'HH24:MI'),
        'cancel', (select r.status from public.cancel_requests r where r.order_id = o.id),
        'items', (select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity, 'cents', i.unit_price_cents * i.quantity) order by i.product_name, i.id)
          from public.order_items i where i.order_id = o.id)) order by o.number desc)
      from public.orders o where o.session_id = v.session_id), '[]'::jsonb))
  from private.session_of(hash) v
$function$;

-- Desfaz a chamada da mesa. Fica no histórico, sem ninguém ter atendido.
create function private.cancel_call(hash text) returns text
language plpgsql security definer set search_path = '' as $$
declare v record;
begin
  select * into v from private.session_of(hash);
  if not found then return 'session'; end if;
  update public.waiter_calls set resolved_at = now() where spot_id = v.spot_id and resolved_at is null;
  return 'ok';
end $$;
revoke all on function private.cancel_call(text) from public;
grant execute on function private.cancel_call(text) to app_server;
