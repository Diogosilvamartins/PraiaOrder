-- Mesmo acesso à cobrança da mesa e do delivery. O prazo do Pix vai em milissegundos, fora de charge para manter o contrato anterior.

create or replace function private.customer_tab(hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('billRequested', t.bill_requested_at is not null,
    'subtotal', v.subtotal, 'service', v.service, 'total', v.total, 'paid', v.paid,
    'pix', exists (select 1 from public.payment_accounts a where a.establishment_id = t.establishment_id),
    'selfPay', (select e.customer_pays from public.establishments e where e.id = t.establishment_id),
    'publicKey', (select a.public_key from public.payment_accounts a where a.establishment_id = t.establishment_id),
    'wantsCard', (select c.wants_card from public.customer_sessions c where c.id = s.session_id),
    'people', (select count(*) from private.tab_people(t.id) p where p.cents > 0),
    'cashFor', (select c.cash_for_cents from public.customer_sessions c where c.id = s.session_id),
    'mine', (select jsonb_build_object('subtotal', p.cents, 'service', p.service, 'paid', p.paid, 'due', p.due) from private.tab_people(t.id) p where p.session_id = s.session_id),
    'items', coalesce((select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity, 'cents', x.cents, 'whole', i.unit_price_cents * i.quantity)
        order by o.number, i.product_name, i.id)
      from private.tab_shares(t.id) x join public.order_items i on i.id = x.item_id join public.orders o on o.id = i.order_id where x.session_id = s.session_id), '[]'::jsonb),
    'link', private.link_status(t.id, s.session_id),
    'charge', pending.charge, 'pixExpiresAt', pending.expires_at)
    || private.payment_view(t.id, s.session_id)
  from private.session_of(hash) s
  join public.tabs t on t.spot_id = s.spot_id and t.status = 'open'
  cross join lateral private.tab_totals(t.id) v
  left join lateral (
    select jsonb_build_object('kind', c.kind, 'code', c.qr_code, 'url', c.checkout_url, 'cents', c.amount_cents) as charge,
      case when c.kind = 'pix' then floor(extract(epoch from c.expires_at) * 1000) end as expires_at
      from private.own_charges(t.id, s.session_id) c
      where (c.session_id = s.session_id or private.protected(t.establishment_id)) and c.status = 'pending' and c.expires_at > now()
      order by c.created_at desc limit 1
  ) pending on true
$$;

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
      'publicKey', (select a.public_key from public.payment_accounts a where a.establishment_id = e.id),
      'charge', pending.charge, 'pixExpiresAt', pending.expires_at,
      'about', private.about(e.id))
      || private.payment_view(o.tab_id, s.session_id)
    from public.orders o join public.deliveries d on d.order_id = o.id join public.establishments e on e.id = o.establishment_id
    cross join lateral private.tab_totals(o.tab_id) v
  left join lateral (
    select jsonb_build_object('kind', c.kind, 'code', c.qr_code, 'url', c.checkout_url, 'cents', c.amount_cents) as charge,
      case when c.kind = 'pix' then floor(extract(epoch from c.expires_at) * 1000) end as expires_at
      from public.online_charges c
        where c.tab_id = o.tab_id and c.session_id = s.session_id and c.status = 'pending' and c.expires_at > now() order by c.created_at desc limit 1
  ) pending on true
    where o.id = target and o.session_id = s.session_id);
end $$;
