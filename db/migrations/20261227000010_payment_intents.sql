-- Parcela persistente e reserva online (RF-01 a RF-08, RF-23 e RF-26 da SPEC pagamentos-duplicados-mercado-pago).
-- Só acrescenta: com a proteção desligada, muda apenas a ordem das travas, e o app anterior segue funcionando.

-- Quem anula venda trava o pedido, a entrega e a comanda, nesta ordem, para o total não mudar enquanto
-- uma cobrança ou um recebimento calcula o que falta (RNF-01).
create function private.lock_sale(target uuid) returns public.orders
language plpgsql security definer set search_path = '' as $$
declare o public.orders := private.lock_order(target);
begin
  if o.id is not null then
    perform 1 from public.deliveries where order_id = target for update;
    perform 1 from public.tabs where id = o.tab_id for update;
  end if;
  return o;
end $$;
revoke execute on function private.lock_sale(uuid) from public;

-- As 3 abaixo são iguais às anteriores, menos a trava.
create or replace function public.cancel_order(target uuid, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders := private.lock_sale(target);
  outcome text; est uuid; previous text;
begin
  est := coalesce(o.establishment_id, (select x.establishment_id from public.orders x where x.id = target));
  outcome := case
    when o.id is null or not private.may_cancel(est, o.created_at) then 'forbidden'
    when o.status in ('delivered', 'cancelled') then 'stale'
    when private.safe_text(why) is null then 'bad'
    else 'ok' end;
  select x.status into previous from public.orders x where x.id = target;
  if outcome = 'ok' then update public.orders set status = 'cancelled' where id = target; end if;
  if est is not null then
    select * into o from public.orders where id = target;
    perform private.log_money(est, case when outcome = 'ok' then 'order.cancelled' else 'order.cancel_denied' end,
      jsonb_build_object('order_id', target, 'number', o.number, 'cents', o.total_cents, 'requester', o.session_id,
        'reason', private.safe_text(why), 'result', outcome, 'before', previous, 'after', o.status));
  end if;
  return outcome;
end $$;

create or replace function public.reject_order(target uuid, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders := private.lock_sale(target);
  outcome text; est uuid; previous text;
begin
  est := coalesce(o.establishment_id, (select x.establishment_id from public.orders x where x.id = target));
  -- O pedido pendente já conta na comanda: recusá-lo anula a venda.
  outcome := case
    when o.id is null or not private.may_cancel(est, o.created_at) then 'forbidden'
    when o.status <> 'pending' then 'stale'
    when private.safe_text(why) is null then 'bad'
    else 'ok' end;
  select x.status into previous from public.orders x where x.id = target;
  if outcome = 'ok' then update public.orders set status = 'cancelled', approved_by = private.uid() where id = target; end if;
  if est is not null then
    select * into o from public.orders where id = target;
    perform private.log_money(est, case when outcome = 'ok' then 'order.rejected' else 'order.reject_denied' end,
      jsonb_build_object('order_id', target, 'number', o.number, 'cents', o.total_cents, 'requester', o.session_id,
        'reason', private.safe_text(why), 'result', outcome, 'before', previous, 'after', o.status));
  end if;
  return outcome;
end $$;

create or replace function public.decide_cancel(target uuid, approve boolean, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders := private.lock_sale(target);
  outcome text; est uuid; previous text;
begin
  est := coalesce(o.establishment_id, (select x.establishment_id from public.orders x where x.id = target));
  select x.status into previous from public.orders x where x.id = target;
  outcome := case
    when o.id is null or approve is null then 'forbidden'
    when approve and not private.may_cancel(est, o.created_at) then 'forbidden'
    when not approve and not private.has_role(est, 'owner', 'manager', 'waiter') then 'forbidden'
    when o.status in ('delivered', 'cancelled')
      or not exists (select 1 from public.cancel_requests r where r.order_id = target and r.status = 'waiting') then 'stale'
    when approve and private.safe_text(why) is null then 'bad'
    else 'ok' end;
  if outcome = 'ok' then
    update public.cancel_requests set status = case when approve then 'approved' else 'refused' end, decided_at = now(), decided_by = private.uid()
      where order_id = target and status = 'waiting';
    if approve then update public.orders set status = 'cancelled' where id = target; end if;
  end if;
  if approve and est is not null then
    select * into o from public.orders where id = target;
    perform private.log_money(est, case when outcome = 'ok' then 'order.cancelled' else 'order.cancel_denied' end,
      jsonb_build_object('order_id', target, 'number', o.number, 'cents', o.total_cents, 'requester', o.session_id, 'asked', true,
        'reason', private.safe_text(why), 'result', outcome, 'before', previous, 'after', o.status));
  elsif outcome = 'ok' then
    insert into public.audit_log (establishment_id, actor_id, action, details)
    values (est, private.uid(), 'order.cancel_refused', jsonb_build_object('order_id', target, 'number', o.number, 'asked', true));
  end if;
  return outcome;
end $$;

-- A parcela: um valor que alguém quer pagar numa comanda. Reúne as tentativas e sobrevive à sessão (RF-26).
create table public.payment_intents (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id),
  tab_id uuid not null,
  session_id uuid references public.customer_sessions (id) on delete set null,
  amount_cents integer not null check (amount_cents > 0),
  -- Preenchido quando a sessão passa a pagar outro valor.
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  unique (id, establishment_id, tab_id),
  foreign key (tab_id, establishment_id) references public.tabs (id, establishment_id)
);
create index payment_intents_tab on public.payment_intents (tab_id);

-- As sessões vinculadas à parcela. Hoje, só a que a criou.
create table public.payment_intent_sessions (
  intent_id uuid not null,
  session_id uuid not null references public.customer_sessions (id) on delete cascade,
  establishment_id uuid not null references public.establishments (id),
  tab_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (intent_id, session_id),
  foreign key (intent_id, establishment_id, tab_id) references public.payment_intents (id, establishment_id, tab_id) on delete cascade
);
create index payment_intent_sessions_session on public.payment_intent_sessions (session_id);

do $$
declare t text;
begin
  foreach t in array array['payment_intents', 'payment_intent_sessions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public', t);
    execute format('create policy owner_functions on public.%I to %I using (true) with check (true)', t, current_user);
  end loop;
end $$;

alter table public.online_charges
  add column intent_id uuid,
  -- A `key` do pedido: repetir devolve a mesma cobrança (RF-08).
  add column request_key uuid,
  -- Nível da proteção quando a cobrança nasceu; nulo com ela desligada.
  add column protection text check (protection in ('online', 'completa')),
  -- Cobrança encerrada que voltou a ficar em aberto pela reversão de uma decisão.
  add column reopened_at timestamptz,
  add foreign key (intent_id, establishment_id, tab_id) references public.payment_intents (id, establishment_id, tab_id);
create index online_charges_intent on public.online_charges (intent_id);
create unique index online_charges_request_key on public.online_charges (session_id, tab_id, request_key) where request_key is not null;
-- 1 cobrança não resolvida por parcela e, por sessão e comanda, só para as criadas com a proteção (RF-05).
-- A reaberta fica de fora: a sessão pode já ter outra, criada quando o valor estava livre.
create unique index online_charges_open_intent on public.online_charges (intent_id)
  where status in ('creating', 'pending') and protection is not null and reopened_at is null;
create unique index online_charges_open_session on public.online_charges (tab_id, session_id)
  where status in ('creating', 'pending') and protection is not null and reopened_at is null;

create function private.charge_reopened() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.reopened_at := now();
  return new;
end $$;
create trigger reopened before update of status on public.online_charges for each row
  when (old.status in ('paid', 'ended') and new.status in ('creating', 'pending')) execute function private.charge_reopened();

-- As cobranças não resolvidas da sessão na comanda: as que ela criou e as das parcelas a que está vinculada.
create function private.own_charges(target uuid, person uuid) returns setof public.online_charges
language sql stable security definer set search_path = '' as $$
  select c.* from public.online_charges c
  where c.tab_id = target and c.status in ('creating', 'pending')
    and (c.session_id = person or c.intent_id in (select l.intent_id from public.payment_intent_sessions l where l.session_id = person))
$$;

-- A parcela desta sessão para este valor: a mesma enquanto não for paga; senão, uma nova. Quem chama já travou a comanda.
create function private.intent_for(est uuid, target uuid, person uuid, cents integer) returns uuid
language plpgsql security definer set search_path = '' as $$
declare intent uuid;
begin
  select i.id into intent from public.payment_intents i
    join public.payment_intent_sessions l on l.intent_id = i.id and l.session_id = person
    where i.tab_id = target and i.ended_at is null and i.amount_cents = cents
      and not exists (select 1 from public.online_charges c where c.intent_id = i.id and c.status = 'paid')
    order by i.created_at desc, i.id limit 1;
  if found then return intent; end if;
  update public.payment_intents i set ended_at = now()
    where i.tab_id = target and i.ended_at is null
      and exists (select 1 from public.payment_intent_sessions l where l.intent_id = i.id and l.session_id = person)
      and not exists (select 1 from public.online_charges c where c.intent_id = i.id and c.status in ('creating', 'pending'));
  insert into public.payment_intents (establishment_id, tab_id, session_id, amount_cents)
  values (est, target, person, cents) returning id into intent;
  insert into public.payment_intent_sessions (intent_id, session_id, establishment_id, tab_id) values (intent, person, est, target);
  return intent;
end $$;

-- A assinatura ganha `key`, com valor padrão: a chamada do app anterior continua igual.
drop function private.start_charge(text, integer, text, uuid, integer);
create function private.start_charge(hash text, parts integer, pay_kind text, target uuid default null::uuid,
  amount integer default null::integer, key uuid default null::uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s record; t public.tabs; v record; c public.online_charges; account text; level text;
  others integer; wanted integer; cents integer; mine integer;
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
  -- Só a mesa: no delivery não há garçom para receber.
  if target is null and not (select e.customer_pays from public.establishments e where e.id = s.establishment_id) then
    return jsonb_build_object('error', 'off');
  end if;
  -- A trava espera uma troca ou desconexão em andamento: a cobrança nunca nasce com uma conta que acabou de sair.
  select a.mp_user_id into account from public.payment_accounts a where a.establishment_id = s.establishment_id for share;
  if not found then return jsonb_build_object('error', 'off'); end if;
  select * into t from public.tabs where (spot_id = s.spot_id or id = s.tab_id) and status = 'open' for update;
  -- Pedido repetido: vale a cobrança original, mesmo que ela já tenha fechado a comanda.
  if key is not null then
    select * into c from public.online_charges x
      where x.session_id = s.session_id and x.request_key = key and x.tab_id = coalesce(t.id, s.tab_id);
    if found then
      if c.kind <> pay_kind or (amount is not null and amount <> c.amount_cents) then return jsonb_build_object('error', 'invalid'); end if;
      return jsonb_build_object('id', c.id, 'establishment', c.establishment_id, 'cents', c.amount_cents, 'ready', true,
        'url', c.checkout_url, 'repeat', true, 'state', private.charge_state(c.id));
    end if;
  end if;
  if t.id is null then return jsonb_build_object('error', 'paid'); end if;
  -- O nível é lido depois da trava (RF-41).
  select p.level into level from public.payment_protection p where p.establishment_id = t.establishment_id;
  if level is null and pay_kind = 'card' and exists (select 1 from public.online_charges x where x.tab_id = t.id
      and x.session_id = s.session_id and x.kind = 'card' and x.status = 'creating' and x.created_at > now() - interval '10 minutes') then
    return jsonb_build_object('error', 'waiting');
  end if;
  select * into v from private.tab_totals(t.id);
  if v.total <= v.paid then return jsonb_build_object('error', 'paid'); end if;
  -- `amount` é o valor que a pessoa digitou; sem ele, vale a parte escolhida.
  wanted := coalesce(amount, case when parts = 0 then coalesce((select p.due from private.tab_people(t.id) p where p.session_id = s.session_id), 0)
    else ceil((v.total - v.paid)::numeric / greatest(1, least(coalesce(parts, 1), 10)))::integer end);

  if level is null then
    -- O que outra pessoa do mesmo local está pagando agora não é cobrado de novo.
    select coalesce(sum(x.amount_cents), 0) into others from public.online_charges x
      where x.tab_id = t.id and x.status in ('creating', 'pending') and x.session_id is distinct from s.session_id
        and x.created_at > now() - interval '10 minutes';
    cents := least(wanted, v.total - v.paid - others);
    if cents <= 0 then return jsonb_build_object('error', 'waiting'); end if;
    select * into c from public.online_charges x where x.tab_id = t.id and x.session_id = s.session_id
      and x.kind = pay_kind and x.status = 'pending' and x.amount_cents = cents and x.expires_at > now() + interval '2 minutes' limit 1;
    if found then return jsonb_build_object('id', c.id, 'establishment', t.establishment_id, 'cents', cents, 'ready', true, 'url', c.checkout_url); end if;
  else
    -- Protegido: toda cobrança não resolvida reserva o valor, de qualquer sessão e idade (RF-01).
    select count(*) into mine from private.own_charges(t.id, s.session_id);
    select coalesce(sum(x.amount_cents), 0) into others from public.online_charges x
      where x.tab_id = t.id and x.status in ('creating', 'pending')
        and x.id not in (select o.id from private.own_charges(t.id, s.session_id) o);
    if mine > 0 then
      -- A sessão tem cobrança sem resultado: nada novo. Só se mostra de novo o que já existe (RF-03, RF-04).
      select * into c from private.own_charges(t.id, s.session_id) limit 1;
      if mine = 1 and c.kind = pay_kind and c.status = 'pending' and c.amount_cents = coalesce(amount, least(wanted, v.total - v.paid - others))
          and (case pay_kind when 'pix' then c.expires_at > now() + interval '2 minutes' and private.charge_state(c.id) = 'waiting_pix'
            else private.charge_state(c.id) = 'in_review' end) then
        return jsonb_build_object('id', c.id, 'establishment', t.establishment_id, 'cents', c.amount_cents, 'ready', true, 'url', c.checkout_url);
      end if;
      return jsonb_build_object('error', 'waiting');
    end if;
    if v.total - v.paid - others <= 0 then return jsonb_build_object('error', 'waiting'); end if;
    -- O valor digitado que não cabe é recusado antes de gravar (RF-02).
    if amount > v.total - v.paid - others then return jsonb_build_object('error', 'changed'); end if;
    cents := least(wanted, v.total - v.paid - others);
    if cents <= 0 then return jsonb_build_object('error', 'waiting'); end if;
  end if;

  if (select count(*) from public.online_charges x where x.tab_id = t.id and x.created_at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('error', 'too_many');
  end if;
  insert into public.online_charges (establishment_id, tab_id, session_id, amount_cents, kind, state, state_at, mp_user_id,
    intent_id, request_key, protection)
  values (t.establishment_id, t.id, s.session_id, cents, pay_kind, 'creating', now(), account,
    private.intent_for(t.establishment_id, t.id, s.session_id, cents), key, level) returning * into c;
  insert into public.charge_events (establishment_id, tab_id, charge_id, to_state, origin)
  values (c.establishment_id, c.tab_id, c.id, c.state, 'send');
  return jsonb_build_object('id', c.id, 'establishment', c.establishment_id, 'cents', cents, 'ready', false);
end $$;

-- Com a proteção ligada, a divisão fica travada enquanto houver cobrança sem resultado, de qualquer idade (RF-23).
create or replace function private.split_locked(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.payments p where p.tab_id = target and p.voided_at is null)
    or exists (select 1 from public.online_charges c where c.tab_id = target and c.status in ('creating', 'pending')
      and (c.created_at > now() - interval '10 minutes' or private.protected(c.establishment_id)))
$$;

-- O que as telas do cliente ganham: a própria tentativa sem resultado, o que ainda se pode pagar e o aviso de
-- outro pagamento, sem dizer de quem. Com a proteção desligada, não há tentativa nem aviso.
create function private.payment_view(target uuid, person uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v record; est uuid; held integer := 0; attempt jsonb; others boolean := false;
begin
  select establishment_id into est from public.tabs where id = target;
  if not found then return jsonb_build_object('attempt', null, 'available', 0, 'otherPayment', false); end if;
  select * into v from private.tab_totals(target);
  if private.protected(est) then
    select coalesce(sum(c.amount_cents), 0), coalesce(bool_or(c.id not in (select o.id from private.own_charges(target, person) o)), false)
      into held, others from public.online_charges c where c.tab_id = target and c.status in ('creating', 'pending');
    -- A que trava primeiro: o Pix aguardando ainda pode ser pago pela própria pessoa.
    select jsonb_build_object('kind', c.kind, 'cents', c.amount_cents, 'state', private.charge_state(c.id),
        'manual', private.needs_decision(c.id))
      into attempt from private.own_charges(target, person) c order by c.state = 'waiting_pix', c.created_at desc limit 1;
  end if;
  return jsonb_build_object('attempt', attempt, 'available', greatest(0, v.total - v.paid - held), 'otherPayment', others);
end $$;

-- As 3 leituras do cliente são iguais às anteriores, mais `attempt`, `available` e `otherPayment`.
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
    || private.payment_view(t.id, s.session_id)
  from private.session_of(hash) s
  join public.tabs t on t.spot_id = s.spot_id and t.status = 'open'
  cross join lateral private.tab_totals(t.id) v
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
      || coalesce(private.customer_tab(hash)::text, '')))
    || private.payment_view((select t.id from public.tabs t where t.spot_id = v.spot_id and t.status = 'open'), v.session_id);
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
      || private.payment_view(o.tab_id, s.session_id)
    from public.orders o join public.deliveries d on d.order_id = o.id join public.establishments e on e.id = o.establishment_id
    cross join lateral private.tab_totals(o.tab_id) v
    where o.id = target and o.session_id = s.session_id);
end $$;

revoke execute on function private.charge_reopened(), private.own_charges(uuid, uuid), private.intent_for(uuid, uuid, uuid, integer),
  private.payment_view(uuid, uuid), private.start_charge(text, integer, text, uuid, integer, uuid) from public;
grant execute on function private.start_charge(text, integer, text, uuid, integer, uuid) to app_server;
