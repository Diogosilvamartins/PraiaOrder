-- Prazo de resolução manual, lista de casos e conciliação sob demanda (RF-17, RF-19, RF-42).
-- Só acrescenta: nenhuma função atual muda, e o app anterior segue funcionando.

-- Primeira vez em que o prazo vencido foi observado; serve só para gravar 1 registro no histórico.
alter table public.online_charges add column flagged_at timestamptz;

-- A marca é calculada na leitura: não depende de agendador, de resposta do Mercado Pago nem de chave válida.
-- Ela não é estado: não muda a cobrança nem libera valor, e sai sozinha quando a cobrança é resolvida.
create function private.needs_decision(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select c.status in ('creating', 'pending') and (c.review_reason is not null or now() >= case
      -- Pix: 5 min depois de vencer.
      when c.kind = 'pix' then c.expires_at + interval '5 minutes'
      -- Cartão: conta da criação, então consultar de novo não reinicia o prazo.
      when private.charge_state(c.id) = 'in_review' then c.created_at + interval '30 minutes'
      else c.created_at + interval '5 minutes' end)
    from public.online_charges c where c.id = target), false)
$$;

-- Grava a marca por prazo na primeira observação. A marca por motivo (`review_reason`) já foi gravada na transição.
create function private.observe_marks(est uuid, target uuid, origin text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  due record;
  state text;
begin
  for due in
    select x.id, x.tab_id from public.online_charges x
    where x.establishment_id = est and x.status in ('creating', 'pending') and (target is null or x.id = target)
      and x.flagged_at is null and x.review_reason is null and private.needs_decision(x.id)
    order by x.tab_id, x.id
  loop
    -- Mesma ordem de travas de `move_charge`: comanda e depois cobrança.
    perform 1 from public.tabs where id = due.tab_id for update;
    update public.online_charges x set flagged_at = now()
      where x.id = due.id and x.flagged_at is null and private.needs_decision(x.id);
    if not found then continue; end if;
    state := private.charge_state(due.id);
    insert into public.charge_events (establishment_id, tab_id, charge_id, from_state, to_state, origin, reason, actor_id)
    values (est, due.tab_id, due.id, state, state, origin, 'deadline', private.uid());
  end loop;
end $$;

-- Cobranças marcadas para resolução manual, só para dono e gerente.
-- `attempts`: cobranças da mesma sessão na comanda.
create function public.payment_cases(est uuid)
returns table (charge_id uuid, tab_id uuid, spot text, cents integer, kind text, state text, mark text,
  attempts integer, created_at timestamptz, history jsonb)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
begin
  if not private.has_role(est, 'owner', 'manager') then return; end if;
  perform private.observe_marks(est, null, 'screen');
  return query
    select c.id, c.tab_id, t.spot_name, c.amount_cents, c.kind, private.charge_state(c.id), coalesce(c.review_reason, 'deadline'),
      (select count(*)::integer from public.online_charges x where x.tab_id = c.tab_id and (x.id = c.id or x.session_id = c.session_id)),
      c.created_at,
      (select coalesce(jsonb_agg(jsonb_build_object('from', e.from_state, 'to', e.to_state, 'origin', e.origin,
          'reason', e.reason, 'actor', e.actor_id, 'at', e.created_at) order by e.id), '[]'::jsonb)
        from public.charge_events e where e.charge_id = c.id)
    from public.online_charges c join public.tabs t on t.id = c.tab_id
    where c.establishment_id = est and private.needs_decision(c.id)
    order by c.created_at, c.id;
end $$;

-- Separa para consulta imediata as pendências do estabelecimento, ou só `target`.
-- Valem os 6 s por cobrança e o `Retry-After`; o intervalo por idade, não.
create function public.claim_now(est uuid, target uuid)
returns table (id uuid, establishment_id uuid, order_id text, cents integer, kind text, created_at timestamptz, mp_user_id text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
begin
  if not private.has_role(est, 'owner', 'manager') then
    raise exception 'sem permissão para conciliar' using errcode = '42501';
  end if;
  perform private.observe_marks(est, target, 'on_demand');
  -- O limite por pedido impede que um toque vire uma rajada no Mercado Pago.
  return query select * from private.claim_unresolved(est, null, target, true, 20);
end $$;

revoke execute on function private.needs_decision(uuid), private.observe_marks(uuid, uuid, text),
  public.payment_cases(uuid), public.claim_now(uuid, uuid) from public;
grant execute on function public.payment_cases(uuid), public.claim_now(uuid, uuid) to app_user;
