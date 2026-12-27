-- Cobrança online com estado detalhado, conta de origem e histórico (RF-14, RF-19).
-- Só acrescenta: `status` continua com os 4 valores de sempre, e o app anterior segue funcionando.

alter table public.online_charges
  -- Nulo quando o motivo do encerramento não é conhecido (linhas antigas e `charge_ended`).
  add column state text check (state in ('creating', 'waiting_pix', 'in_review', 'uncertain', 'approved', 'refused', 'cancelled',
    'expired', 'not_sent', 'not_charged', 'refunded', 'partially_refunded', 'disputed', 'dispute_closed')),
  -- Conta do Mercado Pago que gerou a cobrança; nula quando não há prova de qual foi.
  add column mp_user_id text,
  add column state_at timestamptz,
  -- Última situação que o Mercado Pago confirmou: uma falha de consulta não a apaga.
  add column confirmed_state text,
  -- Motivo de resolução manual que não depende de prazo.
  add column review_reason text;

-- Linhas existentes, pelo que o `status` permite afirmar. Nenhuma é encerrada nem apagada.
update public.online_charges set state_at = created_at,
  state = case status when 'creating' then 'creating' when 'paid' then 'approved'
    else case kind when 'pix' then 'waiting_pix' else 'in_review' end end
  where status <> 'ended';
update public.online_charges set confirmed_state = state where state <> 'creating';
-- Vale a última conexão ou remoção registrada antes da cobrança.
update public.online_charges c set mp_user_id = (
  select last.mp_user_id from (
    select a.action, a.details ->> 'mp_user_id' as mp_user_id from public.audit_log a
    where a.establishment_id = c.establishment_id and a.action in ('payment_account.connected', 'payment_account.removed')
      and a.created_at <= c.created_at
    order by a.created_at desc, a.id desc limit 1) last
  where last.action = 'payment_account.connected');

-- Histórico: só códigos e ids internos. Nunca chave, documento, código Pix ou resposta do Mercado Pago.
create table public.charge_events (
  id bigint generated always as identity primary key,
  establishment_id uuid not null references public.establishments (id),
  tab_id uuid not null,
  charge_id uuid not null references public.online_charges (id),
  from_state text,
  to_state text,
  origin text not null check (origin in ('send', 'screen', 'scheduler', 'webhook', 'on_demand', 'manual', 'legacy')),
  -- Código curto; o formato impede que documento, e-mail ou chave passem por aqui.
  reason text check (reason ~ '^[a-z][a-z0-9_]{0,39}$'),
  actor_id uuid,
  created_at timestamptz not null default now(),
  foreign key (tab_id, establishment_id) references public.tabs (id, establishment_id)
);
create index charge_events_charge on public.charge_events (charge_id, id);
create index charge_events_establishment on public.charge_events (establishment_id, created_at desc);

alter table public.charge_events enable row level security;
alter table public.charge_events force row level security;
revoke all on public.charge_events from public;
do $$ begin
  execute format('create policy owner_functions on public.charge_events to %I using (true) with check (true)', current_user);
end $$;

create function private.charge_events_frozen() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'o histórico de cobranças não é alterado nem apagado';
end $$;
create trigger frozen before update or delete on public.charge_events
  for each row execute function private.charge_events_frozen();
create trigger frozen_truncate before truncate on public.charge_events
  for each statement execute function private.charge_events_frozen();

-- Único caminho de mudança de estado. Trava a comanda e depois a cobrança.
-- `true` quando houve registro no histórico; transição que não vale é ignorada (aviso antigo ou repetido).
create function private.move_charge(target uuid, to_state text, origin text, reason text default null,
  order_id text default null, code text default null) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  c public.online_charges;
  unresolved constant text[] := array['creating', 'waiting_pix', 'in_review', 'uncertain'];
  changed boolean;
  marked boolean;
  allowed boolean;
begin
  if to_state is null or to_state not in ('creating', 'waiting_pix', 'in_review', 'uncertain', 'approved', 'refused', 'cancelled',
    'expired', 'not_sent', 'not_charged', 'refunded', 'partially_refunded', 'disputed', 'dispute_closed') then
    raise exception 'estado de cobrança inválido';
  end if;
  select * into c from public.online_charges where id = target;
  if not found then return false; end if;
  -- Mesma ordem de travas de quem recebe na mão: primeiro a comanda.
  perform 1 from public.tabs where id = c.tab_id for update;
  select * into c from public.online_charges where id = target for update;

  changed := c.state is distinct from to_state;
  allowed := coalesce(case
    when not changed then true
    -- Crédito confirmado vale a partir de qualquer estado; o que já virou pagamento não se repete.
    when to_state = 'approved' then c.status <> 'paid'
    when to_state = 'waiting_pix' then c.kind = 'pix' and c.state in ('creating', 'uncertain')
    when to_state = 'in_review' then c.state in ('creating', 'waiting_pix', 'uncertain')
    when to_state = 'uncertain' then c.state = any (unresolved)
    when to_state in ('refused', 'cancelled', 'expired') then c.state = any (unresolved)
    when to_state = 'not_sent' then c.state = 'creating'
    when to_state = 'not_charged' then origin = 'manual' and c.state = any (unresolved)
      and c.state <> 'in_review' and c.confirmed_state is distinct from 'in_review'
    when to_state = 'refunded' then c.state = any (unresolved) or c.state in ('approved', 'partially_refunded')
    when to_state = 'partially_refunded' then c.state = 'approved'
    when to_state = 'disputed' then c.status = 'paid' and c.state in ('approved', 'partially_refunded', 'refunded')
    when to_state = 'dispute_closed' then c.state = 'disputed'
  end, false);
  if not allowed then return false; end if;

  marked := coalesce(to_state = 'uncertain' and reason in ('partially_refunded', 'charged_back')
    and c.review_reason is distinct from reason, false);

  update public.online_charges x set
    state = to_state,
    state_at = case when changed then now() else x.state_at end,
    confirmed_state = case when changed and origin <> 'manual' and to_state not in ('uncertain', 'not_sent', 'not_charged')
      then to_state else x.confirmed_state end,
    review_reason = case when marked then reason else x.review_reason end,
    mp_order_id = coalesce(x.mp_order_id, order_id),
    qr_code = coalesce(x.qr_code, code),
    status = case
      when to_state = 'approved' or x.status = 'paid' then 'paid'
      when not changed and order_id is null then x.status
      when to_state = any (unresolved) then case when coalesce(x.mp_order_id, order_id) is null then 'creating' else 'pending' end
      else 'ended' end
  where x.id = target;

  if to_state = 'approved' and changed then
    insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, charge_id, payer_id)
    values (c.establishment_id, c.tab_id, c.kind, c.amount_cents, c.id, c.id, c.session_id);
    if exists (select 1 from public.tabs where id = c.tab_id and status = 'open') then perform private.close_if_paid(c.tab_id); end if;
  end if;

  if not (changed or marked) then return false; end if;
  insert into public.charge_events (establishment_id, tab_id, charge_id, from_state, to_state, origin, reason, actor_id)
  values (c.establishment_id, c.tab_id, c.id, c.state, to_state, origin, reason, private.uid());
  return true;
end $$;

-- Estado como deve ser lido: envio sem resultado gravado há mais de 60 s é incerto (o servidor pode ter caído).
create function private.charge_state(target uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when state = 'creating' and state_at < now() - interval '60 seconds' then 'uncertain' else state end
  from public.online_charges where id = target
$$;

-- As funções abaixo mantêm assinatura e efeito; passam a gravar estado e histórico.
create or replace function private.start_charge(hash text, parts integer, pay_kind text, target uuid default null::uuid, amount integer default null::integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s record; t public.tabs; v record; others integer; cents integer; c public.online_charges; account text;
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
  select a.mp_user_id into account from public.payment_accounts a where a.establishment_id = s.establishment_id;
  if not found then return jsonb_build_object('error', 'off'); end if;
  select * into t from public.tabs where (spot_id = s.spot_id or id = s.tab_id) and status = 'open' for update;
  if not found then return jsonb_build_object('error', 'paid'); end if;
  if pay_kind = 'card' and exists (select 1 from public.online_charges x where x.tab_id = t.id and x.session_id = s.session_id
      and x.kind = 'card' and x.status = 'creating' and x.created_at > now() - interval '10 minutes') then
    return jsonb_build_object('error', 'waiting');
  end if;
  select * into v from private.tab_totals(t.id);
  if v.total <= v.paid then return jsonb_build_object('error', 'paid'); end if;
  -- O que outra pessoa do mesmo local está pagando agora não é cobrado de novo.
  select coalesce(sum(x.amount_cents), 0) into others from public.online_charges x
    where x.tab_id = t.id and x.status in ('creating', 'pending') and x.session_id is distinct from s.session_id
      and x.created_at > now() - interval '10 minutes';
  -- `amount` é o valor que a pessoa digitou; nunca passa do que falta.
  cents := least(case when amount is not null then amount when parts = 0 then coalesce((select p.due from private.tab_people(t.id) p where p.session_id = s.session_id), 0)
    else ceil((v.total - v.paid)::numeric / greatest(1, least(coalesce(parts, 1), 10)))::integer end, v.total - v.paid - others);
  if cents <= 0 then return jsonb_build_object('error', 'waiting'); end if;
  select * into c from public.online_charges x where x.tab_id = t.id and x.session_id = s.session_id
    and x.kind = pay_kind and x.status = 'pending' and x.amount_cents = cents and x.expires_at > now() + interval '2 minutes' limit 1;
  if found then return jsonb_build_object('id', c.id, 'establishment', t.establishment_id, 'cents', cents, 'ready', true, 'url', c.checkout_url); end if;
  if (select count(*) from public.online_charges x where x.tab_id = t.id and x.created_at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('error', 'too_many');
  end if;
  insert into public.online_charges (establishment_id, tab_id, session_id, amount_cents, kind, state, state_at, mp_user_id)
  values (t.establishment_id, t.id, s.session_id, cents, pay_kind, 'creating', now(), account) returning * into c;
  insert into public.charge_events (establishment_id, tab_id, charge_id, to_state, origin)
  values (c.establishment_id, c.tab_id, c.id, c.state, 'send');
  return jsonb_build_object('id', c.id, 'establishment', c.establishment_id, 'cents', cents, 'ready', false);
end $$;

create or replace function private.charge_created(target uuid, order_id text, code text, url text) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.online_charges;
begin
  select * into c from public.online_charges where id = target and status = 'creating';
  if not found then return; end if;
  if private.move_charge(target, case c.kind when 'pix' then 'waiting_pix' else 'in_review' end, 'send', null, order_id, code) then
    update public.online_charges set checkout_url = url where id = target;
  end if;
end $$;

create or replace function private.charge_paid(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.move_charge(target, 'approved', 'legacy');
end $$;

-- Cartão recusado pode ser tentado de novo na mesma cobrança: ela só acaba depois do prazo, com folga.
create or replace function private.charge_failed(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.online_charges where id = target and status = 'pending' and expires_at < now() - interval '15 minutes') then
    perform private.move_charge(target, 'refused', 'legacy');
  end if;
end $$;

-- Quem chama não diz o motivo: a cobrança encerra sem estado.
create or replace function private.charge_ended(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.online_charges;
begin
  select * into c from public.online_charges where id = target;
  if not found then return; end if;
  perform 1 from public.tabs where id = c.tab_id for update;
  select * into c from public.online_charges where id = target and status in ('creating', 'pending') for update;
  if not found then return; end if;
  update public.online_charges set status = 'ended', state = null, state_at = now() where id = target;
  insert into public.charge_events (establishment_id, tab_id, charge_id, from_state, origin, actor_id)
  values (c.establishment_id, c.tab_id, c.id, c.state, 'legacy', private.uid());
end $$;

revoke execute on function private.charge_events_frozen(), private.move_charge(uuid, text, text, text, text, text),
  private.charge_state(uuid) from public;
grant execute on function private.move_charge(uuid, text, text, text, text, text), private.charge_state(uuid) to app_server;
