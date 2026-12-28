create or replace function private.charge_disputed(target uuid, detail text, est uuid, account text, cents integer,
  order_id text, reference text, approved_at timestamptz default null, origin text default 'screen') returns text
language plpgsql security definer set search_path = '' as $$
declare
  c public.online_charges;
  p public.payments;
  ending constant text := case when detail in ('settled', 'reimbursed') then detail else 'in_process' end;
begin
  select * into c from public.online_charges where id = target and establishment_id = est;
  if not found then return 'unknown'; end if;
  perform 1 from public.tabs where id = c.tab_id for update;
  select * into c from public.online_charges where id = target for update;

  select * into p from public.payments where charge_id = c.id and voided_at is null;
  -- A consulta pode omitir a conta somente quando a ordem já está vinculada ao pagamento.
  if cents is distinct from c.amount_cents or reference is distinct from c.id::text
    or nullif(btrim(order_id), '') is null
    or (c.mp_order_id is not null and order_id <> c.mp_order_id)
    or (account is not null and account is distinct from c.mp_user_id)
    or (p.id is not null and (c.mp_order_id is null or p.amount_cents is distinct from cents))
    or (p.id is null and (c.status = 'paid' or nullif(btrim(account), '') is null)) then
    if p.id is null and c.status in ('creating', 'pending') then
      perform private.move_charge(c.id, 'uncertain', origin);
    end if;
    perform private.mark_charge(c.id, 'dispute_unmatched', origin);
    return 'unmatched';
  end if;
  if p.id is null then
    perform private.move_charge(c.id, 'approved', origin, null, order_id);
    update public.payments x set settled_at = approved_at where x.charge_id = c.id and x.voided_at is null
    returning x.* into p;
    if p.id is null then raise exception 'a contestação não gerou o pagamento'; end if;
  end if;

  insert into public.charge_disputes as d (establishment_id, tab_id, charge_id, payment_id, cents, status, closed_at)
  values (c.establishment_id, c.tab_id, c.id, p.id, p.amount_cents, ending,
    case when ending <> 'in_process' then clock_timestamp() end)
  -- Só o fim muda a linha: aviso antigo de "em andamento" não a reabre.
  on conflict (charge_id) do update set status = excluded.status, closed_at = excluded.closed_at
    where d.status = 'in_process' and excluded.status <> 'in_process';
  perform private.move_charge(c.id, 'disputed', origin);
  if ending <> 'in_process' then perform private.move_charge(c.id, 'dispute_closed', origin); end if;
  update public.online_charges set review_reason = null
    where id = c.id and review_reason in ('dispute_unmatched', 'charged_back', 'partially_refunded');
  return 'recorded';
end $$;
revoke execute on function private.charge_disputed(uuid, text, uuid, text, integer, text, text, timestamptz, text) from public;
grant execute on function private.charge_disputed(uuid, text, uuid, text, integer, text, text, timestamptz, text) to app_server;
