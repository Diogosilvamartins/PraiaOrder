-- Cupom da conta paga, para o cliente guardar. Não é documento fiscal.
-- Só a sessão encerrada pelo pagamento lê o da própria conta. CPF não sai daqui: só CNPJ, que é público.
create function private.session_receipt(hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'name', e.name, 'legalName', coalesce(p.legal_name, ''), 'cnpj', case when length(p.document) = 14 then p.document end,
    'address', coalesce(p.address, ''), 'whatsapp', p.whatsapp,
    'spot', t.spot_name, 'customer', s.customer_name,
    'at', to_char(t.closed_at at time zone 'America/Bahia', 'DD/MM/YYYY HH24:MI'),
    'orders', coalesce((select jsonb_agg(o.number order by o.number) from public.orders o where o.tab_id = t.id and o.status <> 'cancelled'), '[]'::jsonb),
    'lines', coalesce((select jsonb_agg(jsonb_build_object('name', x.name, 'quantity', x.quantity, 'cents', x.cents) order by x.name, x.cents)
      from (select i.product_name as name, sum(i.quantity)::integer as quantity, sum(i.unit_price_cents * i.quantity)::integer as cents
        from public.order_items i join public.orders o on o.id = i.order_id
        where o.tab_id = t.id and o.status <> 'cancelled' group by i.product_name, i.unit_price_cents) x), '[]'::jsonb),
    'subtotal', v.subtotal, 'service', v.service, 'total', v.total,
    'payments', coalesce((select jsonb_agg(jsonb_build_object('method', coalesce(y.card_kind, y.method), 'cents', y.amount_cents, 'received', y.received_cents)
        order by y.created_at, y.id) from public.payments y where y.tab_id = t.id and y.voided_at is null), '[]'::jsonb))
  from public.customer_sessions s
  join public.tabs t on t.spot_id = s.spot_id and t.status = 'closed' and t.closed_at = s.expires_at
  join public.establishments e on e.id = t.establishment_id
  left join public.establishment_profiles p on p.establishment_id = e.id
  cross join lateral private.tab_totals(t.id) v
  where s.token_hash = hash
  order by t.closed_at desc limit 1
$$;
revoke execute on function private.session_receipt(text) from public;
grant execute on function private.session_receipt(text) to app_server;
