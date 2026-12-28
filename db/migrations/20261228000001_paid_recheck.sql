-- Conferência de pagamentos sem aviso. Só o agendador usa a capacidade restante do lote.
create index online_charges_paid_recheck on public.online_charges
  ((coalesce(checked_at, state_at)), id)
  where status = 'paid' and state in ('approved', 'partially_refunded', 'disputed')
    and mp_order_id is not null;

create function private.claim_paid_recheck(run bigint, batch integer)
returns table (id uuid, establishment_id uuid, order_id text, cents integer, kind text, created_at timestamptz,
  mp_user_id text, state text)
language sql security definer set search_path = '' as $$
  with due as materialized (
    select x.id
    from public.online_charges x
    join public.payment_accounts a on a.establishment_id = x.establishment_id and a.mp_user_id = x.mp_user_id
    join private.reconcile_runs r on r.id = $1 and r.finished_at is null
    join private.reconcile_lock l on l.run_id = r.id and l.expires_at > clock_timestamp()
    where x.status = 'paid' and x.state in ('approved', 'partially_refunded', 'disputed')
      and x.mp_order_id is not null and x.mp_order_id <> ''
      and x.state_at >= now() - interval '90 days' and x.state_at <= now() - interval '30 minutes'
      and (x.checked_at is null or (x.checked_at < r.started_at and x.checked_at <= now() - interval '24 hours'))
      and (x.retry_at is null or x.retry_at <= now())
      and not private.notice_pending(x.id)
    order by coalesce(x.checked_at, x.state_at), x.id
    limit least(10, greatest(0, $2))
    for update of x skip locked
  )
  update public.online_charges c set checked_at = clock_timestamp()
  from due where c.id = due.id
  returning c.id, c.establishment_id, c.mp_order_id, c.amount_cents, c.kind, c.created_at, c.mp_user_id, c.state
$$;
revoke execute on function private.claim_paid_recheck(bigint, integer) from public;
grant execute on function private.claim_paid_recheck(bigint, integer) to app_server;
