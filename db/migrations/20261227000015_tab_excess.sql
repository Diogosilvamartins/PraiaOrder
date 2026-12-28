-- Excedente e destinação autorizada (RF-24, RF-30, RF-31, RF-32, RF-36, RF-45, UI-04 e RNF-05). Vale em todos os
-- níveis de proteção. Só acrescenta estruturas e redefine funções; `tab_totals` tem a mesma forma e, sem devolução
-- nem destinação registrada, o mesmo resultado. Voltar o app: os excedentes continuam registrados, sem ação.

-- Valor pago a mais, ainda sem desfecho (`cents`). Um aberto por comanda; o de uma segunda ordem aprovada é próprio
-- (`charge_id` e `mp_order_id`) e não sai de nenhum recebimento registrado.
create table public.tab_excess (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id),
  tab_id uuid not null,
  origin text not null check (origin in ('overpaid', 'legacy', 'duplicate_order')),
  charge_id uuid references public.online_charges (id),
  mp_order_id text,
  cents integer not null check (cents >= 0),
  status text not null default 'open' check (status in ('open', 'returned', 'destined', 'extinct')),
  created_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz,
  unique (id, establishment_id),
  check ((mp_order_id is null) = (origin <> 'duplicate_order') and (mp_order_id is null) = (charge_id is null)),
  check ((status = 'open') = (cents > 0) and (status = 'open') = (closed_at is null)),
  foreign key (tab_id, establishment_id) references public.tabs (id, establishment_id)
);
create unique index tab_excess_open on public.tab_excess (tab_id) where status = 'open' and mp_order_id is null;
create unique index tab_excess_order on public.tab_excess (charge_id, mp_order_id) where mp_order_id is not null;
create index tab_excess_establishment on public.tab_excess (establishment_id, status, created_at);
create index tab_excess_tab on public.tab_excess (tab_id);

-- Histórico. `cents` é quanto o lançamento mudou o valor em aberto. Só inclusão.
create table public.tab_excess_moves (
  id bigint generated always as identity primary key,
  establishment_id uuid not null references public.establishments (id),
  excess_id uuid not null,
  tab_id uuid not null,
  kind text not null check (kind in ('opened', 'changed', 'extinct', 'returned', 'destined')),
  cents integer not null,
  -- Só na destinação: para onde vai, como o cliente autorizou e quando.
  destination text,
  consent text,
  happened_on date,
  -- Identifica o envio: repetir não resolve 2 vezes.
  request_key uuid,
  actor_id uuid,
  actor_role public.member_role,
  reason text,
  evidence text,
  created_at timestamptz not null default clock_timestamp(),
  unique (excess_id, request_key),
  check (kind <> 'destined' or (destination is not null and consent is not null and happened_on is not null
    and evidence is not null and reason is not null and actor_id is not null)),
  foreign key (excess_id, establishment_id) references public.tab_excess (id, establishment_id),
  foreign key (tab_id, establishment_id) references public.tabs (id, establishment_id)
);
create index tab_excess_moves_tab on public.tab_excess_moves (tab_id, id);

-- Devolução registrada à mão: o app não emite estorno. `payment_id` é nulo quando o recebimento de origem não é
-- um só. Com `mp_order_id`, o dinheiro é de uma segunda ordem, que nunca contou como pago.
create table public.payment_returns (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id),
  tab_id uuid not null,
  excess_id uuid not null,
  payment_id uuid references public.payments (id),
  mp_order_id text,
  cents integer not null check (cents > 0),
  method text not null check (method in ('cash', 'card', 'pix', 'mercado_pago')),
  -- Data informada por quem registrou. Não decide autorização.
  returned_on date not null,
  -- Caixa do recebimento de origem.
  cash_session_id uuid references public.cash_sessions (id),
  reason text not null,
  evidence text not null,
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  foreign key (excess_id, establishment_id) references public.tab_excess (id, establishment_id),
  foreign key (tab_id, establishment_id) references public.tabs (id, establishment_id)
);
create index payment_returns_tab on public.payment_returns (tab_id);

do $$
declare t text;
begin
  foreach t in array array['tab_excess', 'tab_excess_moves', 'payment_returns'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public', t);
    execute format('create policy owner_functions on public.%I to %I using (true) with check (true)', t, current_user);
  end loop;
end $$;

create trigger frozen before update or delete on public.tab_excess_moves for each row execute function private.history_frozen();
create trigger frozen_truncate before truncate on public.tab_excess_moves for each statement execute function private.history_frozen();
create trigger frozen before update or delete on public.payment_returns for each row execute function private.history_frozen();
create trigger frozen_truncate before truncate on public.payment_returns for each statement execute function private.history_frozen();

-- O que já saiu do pago: devolvido e destinado, sem contar o de segunda ordem.
create function private.tab_settled(target uuid, out returned integer, out destined integer)
language sql stable security definer set search_path = '' as $$
  select
    (select coalesce(sum(r.cents), 0)::integer from public.payment_returns r where r.tab_id = target and r.mp_order_id is null),
    (select coalesce(-sum(m.cents), 0)::integer from public.tab_excess_moves m
      join public.tab_excess e on e.id = m.excess_id
      where m.tab_id = target and m.kind = 'destined' and e.mp_order_id is null)
$$;

-- A única conta de valores. Mesma forma da anterior; o pago não inclui o devolvido nem o destinado, que não
-- podem quitar consumo novo (RF-31).
create or replace function private.tab_totals(target uuid)
returns table (subtotal integer, service integer, total integer, paid integer)
language sql stable security definer set search_path = '' as $$
  select s.subtotal, f.service, s.subtotal + f.service, p.paid - z.returned - z.destined
  from public.tabs t
  join public.establishments e on e.id = t.establishment_id
  cross join lateral (select coalesce(sum(o.total_cents), 0)::integer as subtotal
    from public.orders o where o.tab_id = t.id and o.status <> 'cancelled') s
  cross join lateral (select case when t.service_waived then 0
    else round(s.subtotal * coalesce(t.service_percent, e.service_percent) / 100.0)::integer end as service) f
  cross join lateral (select coalesce(sum(x.amount_cents), 0)::integer as paid
    from public.payments x where x.tab_id = t.id and x.voided_at is null) p
  cross join lateral private.tab_settled(t.id) z
  where t.id = target
$$;

-- Igual à anterior: `paid` é o recebido, `refunded` o devolvido, e `excess` o que ainda passa do total.
create or replace function private.tab_money(target uuid)
returns table (total integer, paid integer, refunded integer, reserved integer, available integer,
  refund_due integer, pending integer, loss integer, courtesy integer, excess integer)
language sql stable security definer set search_path = '' as $$
  select v.total, v.paid + z.returned + z.destined, z.returned, r.reserved, greatest(0, v.total - v.paid - r.reserved),
    0, s.pending, s.loss, s.courtesy, greatest(0, v.paid - v.total)
  from public.tabs t
  cross join lateral private.tab_totals(t.id) v
  cross join lateral private.tab_settled(t.id) z
  cross join lateral (select coalesce(sum(x.amount_cents), 0)::integer as reserved
    from public.online_charges x
    where x.tab_id = t.id and x.establishment_id = t.establishment_id and x.status in ('creating', 'pending')) r
  cross join lateral private.debt_split(t.id,
    case when exists (select 1 from public.tab_debts d where d.tab_id = t.id)
      then greatest(0, v.total - v.paid) else 0 end) s
  where t.id = target
$$;

-- Acerta os excedentes da comanda com o que ela deve e recebeu. Repetir não muda nada.
create function private.sync_excess(target uuid, found_as text default 'overpaid') returns void
language plpgsql security definer set search_path = '' as $$
declare
  t public.tabs;
  e public.tab_excess;
  c public.online_charges;
  extra record;
  over integer;
  created uuid;
begin
  select * into t from public.tabs where id = target for update;
  if not found then return; end if;
  select greatest(0, v.paid - v.total) into over from private.tab_totals(target) v;
  select * into e from public.tab_excess x where x.tab_id = target and x.status = 'open' and x.mp_order_id is null for update;
  if not found then
    if over > 0 then
      insert into public.tab_excess (establishment_id, tab_id, origin, cents)
      values (t.establishment_id, target, found_as, over) returning id into created;
      insert into public.tab_excess_moves (establishment_id, excess_id, tab_id, kind, cents, actor_id)
      values (t.establishment_id, created, target, 'opened', over, private.uid());
    end if;
  elsif e.cents <> over then
    update public.tab_excess set cents = over, status = case when over > 0 then 'open' else 'extinct' end,
      closed_at = case when over > 0 then null else clock_timestamp() end
    where id = e.id;
    insert into public.tab_excess_moves (establishment_id, excess_id, tab_id, kind, cents, actor_id)
    values (t.establishment_id, e.id, target, case when over > 0 then 'changed' else 'extinct' end, over - e.cents, private.uid());
  end if;

  -- Cada ordem aprovada além da que virou o pagamento.
  for c in
    select x.* from public.online_charges x where x.tab_id = target and x.status = 'paid'
      and (select count(*) from public.charge_orders o where o.charge_id = x.id and o.state = 'approved') > 1
  loop
    for extra in
      select o.mp_order_id from public.charge_orders o where o.charge_id = c.id and o.state = 'approved'
      order by o.mp_order_id is not distinct from c.mp_order_id desc, o.id offset 1
    loop
      insert into public.tab_excess (establishment_id, tab_id, origin, charge_id, mp_order_id, cents)
      values (c.establishment_id, target, 'duplicate_order', c.id, extra.mp_order_id, c.amount_cents)
      on conflict (charge_id, mp_order_id) where mp_order_id is not null do nothing
      returning id into created;
      if found then
        insert into public.tab_excess_moves (establishment_id, excess_id, tab_id, kind, cents)
        values (c.establishment_id, created, target, 'opened', c.amount_cents);
      end if;
    end loop;
  end loop;
end $$;

-- Pagamento, pedido, cancelamento e taxa. Adiado para o fim da transação: vale o estado final, e não um passo
-- que a própria função desfaz. Quem mudou o valor já travou a comanda.
create function private.excess_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare target uuid := case when tg_table_name = 'tabs' then (to_jsonb(new) ->> 'id')::uuid else (to_jsonb(new) ->> 'tab_id')::uuid end;
begin
  if target is not null then perform private.sync_excess(target); end if;
  return null;
end $$;
create constraint trigger sync_excess after insert or update of voided_at on public.payments
  deferrable initially deferred for each row execute function private.excess_changed();
create constraint trigger sync_excess after insert on public.orders
  deferrable initially deferred for each row execute function private.excess_changed();
-- Só o que muda o total: andar o pedido na cozinha não trava a comanda.
create constraint trigger sync_excess_total after update of status, total_cents, tab_id on public.orders
  deferrable initially deferred for each row
  when (old.total_cents is distinct from new.total_cents or old.tab_id is distinct from new.tab_id
    or (old.status = 'cancelled') is distinct from (new.status = 'cancelled'))
  execute function private.excess_changed();
create constraint trigger sync_excess after update of service_waived, service_percent on public.tabs
  deferrable initially deferred for each row execute function private.excess_changed();
create constraint trigger sync_excess after insert or update of state on public.charge_orders
  deferrable initially deferred for each row execute function private.excess_changed();

-- Comandas que já estavam pagas acima do total: 1 excedente cada. É legado o que foi recebido antes da correção.
create function private.adopt_excess(est uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare due record;
begin
  for due in
    select t.id, p.last < d.deployed_at as old
    from public.tabs t
    cross join private.legacy_deployment d
    cross join lateral (select max(x.created_at) as last from public.payments x where x.tab_id = t.id and x.voided_at is null) p
    cross join lateral private.tab_totals(t.id) v
    where (adopt_excess.est is null or t.establishment_id = adopt_excess.est) and p.last is not null and v.paid > v.total
    order by t.id
  loop
    perform private.sync_excess(due.id, case when due.old then 'legacy' else 'overpaid' end);
  end loop;
end $$;

-- O recebimento de onde sai uma devolução: só quando a comanda tem um só. Segunda ordem não tem nenhum.
create function private.excess_payment(target uuid) returns public.payments
language sql stable security definer set search_path = '' as $$
  select p.* from public.tab_excess e join public.payments p on p.tab_id = e.tab_id and p.voided_at is null
  where e.id = target and e.mp_order_id is null
    and (select count(*) from public.payments x where x.tab_id = e.tab_id and x.voided_at is null) = 1
$$;

-- Devolvido ou destinado com autorização do cliente; não há como reter. `key` repetida devolve `ok`.
create function public.resolve_excess(target uuid, outcome text, cents integer, pay_method text, happened_on date,
  destination text, consent text, why text, evidence text, key uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  e public.tab_excess;
  p public.payments;
  previous jsonb;
  following jsonb;
  rest integer;
begin
  select * into e from public.tab_excess where id = target;
  if not found or not private.has_role(e.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  -- Mesma ordem de travas de sempre: comanda e depois excedente.
  perform 1 from public.tabs where id = e.tab_id for update;
  select * into e from public.tab_excess where id = target for update;
  -- O papel é lido de novo depois das travas.
  if not private.has_role(e.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  if exists (select 1 from public.tab_excess_moves m where m.excess_id = target and m.request_key = key) then return 'ok'; end if;

  if outcome = 'returned' then
    p := private.excess_payment(target);
    -- K2: o dia e o caixa são os do recebimento, travados agora. Sem vínculo comprovado, só o dono.
    if not (case when p.id is null then private.has_role(e.establishment_id, 'owner')
        else private.may_refund(e.establishment_id, p.created_at, p.cash_session_id) end) then
      perform private.log_money(e.establishment_id, 'excess.return_denied', jsonb_build_object('excess_id', target,
        'cents', resolve_excess.cents, 'payment_id', p.id, 'cash_session_id', p.cash_session_id,
        'reason', private.safe_text(why), 'result', 'forbidden', 'before', e.status, 'after', e.status));
      return 'forbidden';
    end if;
  end if;

  if key is null or outcome is null or outcome not in ('returned', 'destined') or cents is null or cents <= 0
    or happened_on is null or happened_on > (clock_timestamp() at time zone 'America/Sao_Paulo')::date
    or private.safe_text(why) is null or private.safe_text(evidence) is null
    or (outcome = 'returned' and (pay_method is null or pay_method not in ('cash', 'card', 'pix', 'mercado_pago')))
    or (outcome = 'destined' and (private.safe_text(destination) is null or private.safe_text(consent) is null)) then
    return 'bad';
  end if;
  if e.status <> 'open' then return 'stale'; end if;
  if cents > e.cents then return 'bad'; end if;

  select to_jsonb(m) into previous from private.tab_money(e.tab_id) m;
  insert into public.tab_excess_moves (establishment_id, excess_id, tab_id, kind, cents, destination, consent, happened_on,
    request_key, actor_id, actor_role, reason, evidence)
  values (e.establishment_id, e.id, e.tab_id, outcome, -cents,
    case when outcome = 'destined' then private.safe_text(destination) end,
    case when outcome = 'destined' then private.safe_text(consent) end,
    happened_on, key, private.uid(), private.role_in(e.establishment_id), private.safe_text(why), private.safe_text(evidence));
  if outcome = 'returned' then
    insert into public.payment_returns (establishment_id, tab_id, excess_id, payment_id, mp_order_id, cents, method,
      returned_on, cash_session_id, reason, evidence, created_by)
    values (e.establishment_id, e.tab_id, e.id, p.id, e.mp_order_id, cents, pay_method, happened_on, p.cash_session_id,
      private.safe_text(why), private.safe_text(evidence), private.uid());
  end if;
  rest := e.cents - cents;
  update public.tab_excess x set cents = rest, status = case when rest > 0 then 'open' else outcome end,
    closed_at = case when rest > 0 then null else clock_timestamp() end
  where x.id = e.id;
  perform private.sync_excess(e.tab_id);
  select to_jsonb(m) into following from private.tab_money(e.tab_id) m;
  insert into public.money_actions (establishment_id, tab_id, charge_id, action, actor_id, actor_role, reason, evidence,
    cents, values_before, values_after)
  values (e.establishment_id, e.tab_id, e.charge_id, 'excess.' || outcome, private.uid(), private.role_in(e.establishment_id),
    private.safe_text(why), private.safe_text(evidence), cents, previous, following);
  return 'ok';
end $$;

-- Anular um recebimento que já teve devolução, ou cujo valor já foi destinado, deixaria o pago negativo.
create function private.payment_settled(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.payment_returns r where r.payment_id = target)
    or coalesce((select v.paid < p.amount_cents from public.payments p cross join lateral private.tab_totals(p.tab_id) v
      where p.id = target and p.voided_at is null), false)
$$;

-- Igual à anterior, sem anular recebimento com devolução ou destinação.
create or replace function public.void_payment(target uuid, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare p public.payments; t public.tabs; outcome text;
begin
  select * into p from public.payments where id = target;
  if p.id is null then return 'forbidden'; end if;
  -- Cobrança online não se anula aqui; quem não é da gestão nem chega a travar a comanda.
  if p.charge_id is null and private.has_role(p.establishment_id, 'owner', 'manager') then
    t := private.lock_tab(p.tab_id);
    select * into p from public.payments where id = target;
  end if;
  outcome := case
    when t.id is null or not private.has_role(p.establishment_id, 'owner', 'manager') then 'forbidden'
    when t.status <> 'open' or p.voided_at is not null or private.payment_settled(target) then 'stale'
    when not private.may_refund(p.establishment_id, p.created_at, p.cash_session_id) then 'forbidden'
    when private.safe_text(why) is null then 'bad'
    else 'ok' end;
  if outcome = 'ok' then
    update public.payments set voided_at = now(), voided_by = private.uid() where id = target;
  end if;
  perform private.log_money(p.establishment_id, case when outcome = 'ok' then 'payment.voided' else 'payment.void_denied' end,
    jsonb_build_object('payment_id', target, 'cents', p.amount_cents, 'cash_session_id', p.cash_session_id, 'requester', p.payer_id,
      'reason', private.safe_text(why), 'result', outcome,
      'before', case when p.voided_at is null then 'received' else 'voided' end,
      'after', case when outcome = 'ok' or p.voided_at is not null then 'voided' else 'received' end));
  return outcome;
end $$;

-- Igual à anterior, sem desfazer decisão cujo recebimento já teve devolução ou destinação.
create or replace function public.revert_action(target uuid, why text, evidence text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  a public.money_actions;
  c public.online_charges;
  t public.tabs;
  p public.payments;
  back text;
  previous jsonb;
  following jsonb;
  owed integer;
  debt uuid;
begin
  select * into a from public.money_actions where id = target;
  if not found or not private.has_role(a.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  if a.action not in ('charge.charged', 'charge.not_charged') then return 'bad'; end if;
  -- Mesma ordem de travas de `move_charge`: comanda e depois cobrança.
  select * into t from public.tabs where id = a.tab_id for update;
  select * into c from public.online_charges where id = a.charge_id for update;
  -- O papel é lido de novo depois das travas.
  if not private.has_role(a.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  if exists (select 1 from public.money_actions x where x.reverts = target)
    or not coalesce(case a.action
      when 'charge.charged' then c.state = 'approved' and c.confirmed_state is distinct from 'approved'
      else c.state = 'not_charged' end, false)
    or exists (select 1 from public.payments x where x.charge_id = c.id and private.payment_settled(x.id)) then
    return 'stale';
  end if;
  -- Anular o recebimento tem os limites de qualquer estorno: o gerente, só no dia e com o caixa original aberto.
  select * into p from public.payments where charge_id = c.id and voided_at is null for update;
  if found and not private.may_refund(a.establishment_id, p.created_at, p.cash_session_id) then
    perform private.log_money(a.establishment_id, 'payment.void_denied', jsonb_build_object('payment_id', p.id,
      'cents', p.amount_cents, 'cash_session_id', p.cash_session_id, 'reason', private.safe_text(why),
      'result', 'forbidden', 'before', 'received', 'after', 'received'));
    return 'forbidden';
  end if;
  if private.safe_text(why) is null or private.safe_text(evidence) is null then return 'bad'; end if;

  back := case
    when c.mp_order_id is null then 'uncertain'
    when c.kind = 'pix' then 'waiting_pix'
    when (select e.from_state from public.charge_events e where e.charge_id = c.id and e.origin = 'manual' and e.to_state = c.state
      order by e.id desc limit 1) = 'in_review' then 'in_review'
    else 'uncertain' end;
  select to_jsonb(m) into previous from private.tab_money(c.tab_id) m;
  if not private.move_charge(c.id, back, 'manual', 'reverted') then
    raise exception 'a reversão não se aplica ao estado da cobrança';
  end if;
  -- Comanda fechada que voltou a dever ganha a pendência. A que já tem recebeu o lançamento com a anulação.
  if t.status = 'closed' and not exists (select 1 from public.tab_debts d where d.tab_id = t.id) then
    select v.total - v.paid into owed from private.tab_totals(t.id) v;
    if owed > 0 then
      insert into public.tab_debts (establishment_id, tab_id) values (t.establishment_id, t.id) returning id into debt;
      insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, charge_ids, actor_id, actor_role, reason, evidence)
      values (t.establishment_id, debt, t.id, 'reverted', owed, array[c.id], private.uid(), private.role_in(t.establishment_id),
        private.safe_text(why), private.safe_text(evidence));
    end if;
  end if;
  select to_jsonb(m) into following from private.tab_money(c.tab_id) m;
  insert into public.money_actions (establishment_id, tab_id, charge_id, action, actor_id, actor_role, reason, evidence,
    cents, values_before, values_after, reverts)
  values (a.establishment_id, a.tab_id, a.charge_id, 'charge.reverted', private.uid(), private.role_in(a.establishment_id),
    private.safe_text(why), private.safe_text(evidence), c.amount_cents, previous, following, target);
  return 'ok';
end $$;

-- Igual à anterior, mais a conversão do que já estava pago acima do total. O retorno conta só cobranças.
create or replace function private.adopt_legacy(est uuid, batch integer default 200) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  account text;
  due record;
  c public.online_charges;
  intent uuid;
  person uuid;
  guessed boolean;
  adopted integer := 0;
begin
  -- Mesma ordem de travas de `start_charge`: conta, comanda e cobrança.
  select a.mp_user_id into account from public.payment_accounts a where a.establishment_id = est for share;
  for due in
    select x.id, x.tab_id from public.online_charges x
    where x.establishment_id = est and x.status in ('creating', 'pending') and x.intent_id is null
    order by x.tab_id, x.id limit batch
  loop
    perform 1 from public.tabs where id = due.tab_id for update;
    select * into c from public.online_charges x
      where x.id = due.id and x.status in ('creating', 'pending') and x.intent_id is null for update;
    if not found then continue; end if;
    select g.id into person from public.customer_sessions g where g.id = c.session_id;
    insert into public.payment_intents (establishment_id, tab_id, session_id, amount_cents)
    values (c.establishment_id, c.tab_id, person, c.amount_cents) returning id into intent;
    if person is not null then
      insert into public.payment_intent_sessions (intent_id, session_id, establishment_id, tab_id)
      values (intent, person, c.establishment_id, c.tab_id);
    end if;
    -- Linha no formato antigo: o estado que o `status` permite afirmar.
    update public.online_charges x set intent_id = intent, adopted_at = now(),
      state = coalesce(x.state, case when x.status = 'creating' then 'creating' when x.kind = 'pix' then 'waiting_pix' else 'uncertain' end),
      state_at = coalesce(x.state_at, x.created_at)
    where x.id = c.id returning * into c;
    adopted := adopted + 1;
    if c.mp_user_id is not distinct from account and account is not null then continue; end if;

    -- A migração dos estados deu o cartão pendente como em análise sem perguntar ao Mercado Pago. Sem a conta,
    -- não há como conferir, e essa suposição impediria a decisão "não cobrado".
    guessed := c.state = 'in_review' and not exists (select 1 from public.charge_events e
      where e.charge_id = c.id and e.to_state = 'in_review');
    update public.online_charges x set review_reason = coalesce(x.review_reason, 'account_unavailable'),
      state = case when guessed then 'uncertain' else x.state end,
      confirmed_state = case when guessed then null else x.confirmed_state end,
      state_at = case when guessed then now() else x.state_at end
    where x.id = c.id;
    insert into public.charge_events (establishment_id, tab_id, charge_id, from_state, to_state, origin, reason)
    values (c.establishment_id, c.tab_id, c.id, c.state, case when guessed then 'uncertain' else c.state end,
      'legacy', 'account_unavailable');
  end loop;
  perform private.adopt_excess(est);
  return adopted;
end $$;

-- Igual à anterior, com os excedentes abertos em `excess`; `over` fica só com o que ainda não virou um.
create or replace function public.money_watch(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when private.has_role(est, 'owner', 'manager') then jsonb_build_object(
    'debts', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'tabId', t.id, 'spot', t.spot_name, 'cents', s.pending,
          'minutes', floor(extract(epoch from now() - d.created_at) / 60)::integer, 'since', d.created_at,
          'reason', o.reason, 'evidence', coalesce(o.evidence, 'sem evidência'),
          'by', (select f.username from public.profiles f where f.user_id = o.actor_id),
          'charges', (select count(*) from public.online_charges c where c.tab_id = t.id and c.status in ('creating', 'pending')))
          order by d.created_at, d.id)
        from public.tab_debts d join public.tabs t on t.id = d.tab_id
        cross join lateral private.tab_totals(t.id) v
        cross join lateral private.debt_split(t.id, greatest(0, v.total - v.paid)) s
        cross join lateral (select m.reason, m.evidence, m.actor_id from public.tab_debt_moves m
          where m.debt_id = d.id and m.kind in ('released', 'reverted') order by m.id limit 1) o
        where d.establishment_id = est and s.pending > 0), '[]'::jsonb),
    'excess', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'tabId', t.id, 'spot', t.spot_name, 'cents', x.cents,
          'origin', x.origin,
          -- O gerente só registra a devolução no dia do recebimento e com o caixa dele aberto (K2).
          'ownerOnly', not coalesce(private.is_today(p.created_at) and exists (select 1 from public.cash_sessions k
            where k.id = p.cash_session_id and k.closed_at is null), false),
          'minutes', floor(extract(epoch from now() - x.created_at) / 60)::integer, 'since', x.created_at) order by x.created_at, x.id)
        from public.tab_excess x join public.tabs t on t.id = x.tab_id
        left join lateral private.excess_payment(x.id) p on true
        where x.establishment_id = est and x.status = 'open'), '[]'::jsonb),
    'over', coalesce((select jsonb_agg(jsonb_build_object('tabId', t.id, 'spot', t.spot_name, 'cents', v.paid - v.total,
          'minutes', floor(extract(epoch from now() - z.at) / 60)::integer, 'since', z.at) order by z.at, t.id)
        from public.tabs t
        cross join lateral (select max(p.created_at) as at from public.payments p where p.tab_id = t.id and p.voided_at is null) z
        cross join lateral private.tab_totals(t.id) v
        where t.establishment_id = est and z.at is not null and v.paid > v.total
          and not exists (select 1 from public.tab_excess x where x.tab_id = t.id and x.status = 'open' and x.mp_order_id is null)), '[]'::jsonb),
    'decided', coalesce((select jsonb_agg(x.item order by x.at desc) from (
        select a.created_at as at, jsonb_build_object('id', a.id, 'tabId', t.id, 'spot', t.spot_name, 'cents', a.cents,
          'decision', split_part(a.action, '.', 2),
          'minutes', floor(extract(epoch from now() - a.created_at) / 60)::integer, 'since', a.created_at,
          'by', (select f.username from public.profiles f where f.user_id = a.actor_id),
          'reason', a.reason, 'evidence', a.evidence, 'closed', t.status = 'closed',
          'total', m.total, 'paid', m.paid - m.refunded, 'reserved', m.reserved) as item
        from public.money_actions a
        join public.online_charges c on c.id = a.charge_id
        join public.tabs t on t.id = a.tab_id
        cross join lateral private.tab_money(t.id) m
        where a.establishment_id = est
          and ((a.action = 'charge.charged' and c.state = 'approved' and c.confirmed_state is distinct from 'approved')
            or (a.action = 'charge.not_charged' and c.state = 'not_charged'))
          and not exists (select 1 from public.money_actions r where r.reverts = a.id)
        order by a.created_at desc limit 50) x), '[]'::jsonb)) end
$$;

-- Igual à anterior, com o aviso de cada excedente aberto para dono e gerente.
CREATE OR REPLACE FUNCTION public.staff_feed(est uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      || coalesce((select string_agg(c.id::text || private.call_rings(c.id), ',' order by c.id) from public.waiter_calls c
        where c.establishment_id = est and c.resolved_at is null), '')
      || coalesce((select string_agg(t.id::text || t.status || t.service_waived::text || (t.bill_requested_at is not null)::text
            || (select count(*) from public.payments p where p.tab_id = t.id and p.voided_at is null), ',' order by t.id)
        from public.tabs t where t.establishment_id = est and t.opened_at > now() - interval '1 day'), '')
      || coalesce((select string_agg(p.id::text || coalesce(p.hold, '') || coalesce(p.waiter_id::text, ''), ',' order by p.id) from public.spots p where p.establishment_id = est), '')
      || coalesce((select string_agg(w.id::text || w.status || coalesce(w.spot_id::text, ''), ',' order by w.id)
        from public.waitlist_entries w where money and w.establishment_id = est), '')
      || coalesce((select string_agg(d.order_id::text || d.status || coalesce(d.courier_id::text, ''), ',' order by d.order_id)
        from public.deliveries d where d.establishment_id = est and d.created_at > now() - interval '1 day'), '')
      || coalesce((select string_agg(r.order_id::text || r.status, ',' order by r.order_id) from public.cancel_requests r
        where r.establishment_id = est and r.created_at > now() - interval '1 day'), '')
      || coalesce((select string_agg(s.item_id::text || s.session_id || coalesce(s.amount_cents, -1), ',' order by s.item_id, s.session_id)
        from public.tabs t join public.orders o on o.tab_id = t.id join public.order_items i on i.order_id = o.id join public.item_shares s on s.item_id = i.id
        where money and t.establishment_id = est and t.status = 'open'), '')
      || coalesce((select string_agg(c.id::text || coalesce(c.customer_name, '') || coalesce(c.cash_for_cents, -1) || c.wants_card::text || coalesce(c.wants_cents, -1), ',' order by c.id)
        from public.tabs t join public.customer_sessions c on c.spot_id = t.spot_id and c.expires_at > now()
        where money and t.establishment_id = est and t.status = 'open'), '')
      || coalesce((select string_agg(x.id::text || x.cents, ',' order by x.id) from public.tab_excess x
        where mine in ('owner', 'manager') and x.establishment_id = est and x.status = 'open'), '')
      || coalesce((select string_agg(c.id::text, ',' order by c.id) from public.online_charges c
        where mine in ('owner', 'manager') and c.establishment_id = est and c.status in ('creating', 'pending')
          and private.needs_decision(c.id)), '')
      -- O aviso de pagamento em confirmação aparece, muda e some sem ninguém recarregar.
      || coalesce((select string_agg(c.id::text || c.status, ',' order by c.id) from public.online_charges c
        where (money or mine = 'courier') and c.establishment_id = est and c.status in ('creating', 'pending')), '')),
    'alerts', coalesce((select jsonb_agg(a.key) from (
        select 'novo:' || o.id as key from public.orders o where o.establishment_id = est and o.status = 'pending'
          and (floor or exists (select 1 from public.order_items i where i.order_id = o.id and i.station = mine::text))
        union all
        select 'chamada:' || c.id from public.waiter_calls c where floor and c.establishment_id = est and c.resolved_at is null and private.call_rings(c.id)
        union all
        select 'conta:' || t.id from public.tabs t where money and t.establishment_id = est and t.status = 'open' and t.bill_requested_at is not null
        union all
        select 'dinheiro:' || c.id || ':' || c.cash_for_cents from public.tabs t join public.customer_sessions c on c.spot_id = t.spot_id and c.expires_at > now()
          where money and t.establishment_id = est and t.status = 'open' and c.cash_for_cents is not null
        union all
        select 'maquininha:' || c.id from public.tabs t join public.customer_sessions c on c.spot_id = t.spot_id and c.expires_at > now()
          where money and t.establishment_id = est and t.status = 'open' and c.wants_card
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
        union all
        select 'resolver:' || c.id from public.online_charges c
          where mine in ('owner', 'manager') and c.establishment_id = est and c.status in ('creating', 'pending')
            and c.intent_id is not null and c.adopted_at is null and private.needs_decision(c.id)
        union all
        select 'excedente:' || x.id from public.tab_excess x
          where mine in ('owner', 'manager') and x.establishment_id = est and x.status = 'open'
        union all
        select 'legado:' || est where mine in ('owner', 'manager') and exists (select 1 from public.online_charges c
          where c.establishment_id = est and c.status in ('creating', 'pending')
            and (c.intent_id is null or c.adopted_at is not null) and private.needs_decision(c.id))
      ) a), '[]'::jsonb));
end $function$;

-- Igual à anterior, com `moneyAtRisk`, para o aviso antes de cancelar.
create or replace function public.order_board(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', o.id, 'number', o.number, 'spot', o.spot_name, 'status', o.status, 'note', o.note, 'totalCents', o.total_cents,
      'time', to_char(o.created_at at time zone 'America/Bahia', 'DD/MM HH24:MI'),
      'autoAt', case when o.status = 'pending' and e.auto_approve_enabled then
        to_char((o.waiting_since + make_interval(mins => e.auto_approve_minutes)) at time zone 'America/Bahia', 'HH24:MI') end,
      'cancel', (select r.reason from public.cancel_requests r where r.order_id = o.id and r.status = 'waiting' and o.status not in ('delivered', 'cancelled')),
      -- Comanda que já recebeu, ou com cobrança não resolvida: cancelar pode deixar valor a devolver.
      'moneyAtRisk', private.has_role(est, 'owner', 'manager') and (
        exists (select 1 from public.payments p where p.tab_id = o.tab_id and p.voided_at is null)
        or exists (select 1 from public.online_charges x where x.tab_id = o.tab_id and x.status in ('creating', 'pending'))),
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

revoke execute on function private.tab_settled(uuid), private.sync_excess(uuid, text), private.excess_changed(),
  private.adopt_excess(uuid), private.excess_payment(uuid), private.payment_settled(uuid),
  public.resolve_excess(uuid, text, integer, text, date, text, text, text, text, uuid) from public;
grant execute on function public.resolve_excess(uuid, text, integer, text, date, text, text, text, text, uuid) to app_user;

-- O que já estava pago acima do total quando a migração chegou.
select private.adopt_excess();
