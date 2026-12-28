-- Decisão manual sobre cobrança sem prova, registro da decisão e proteção da conta conectada
-- (RF-18, RF-19, RF-22, RF-40 e RF-45). Vale em todos os níveis de proteção.
-- Voltar o app tira a ação de decidir, mas a proteção da conta continua aqui.

-- Uma linha por decisão manual. Só inclusão: nada é alterado nem apagado.
create table public.money_actions (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id),
  tab_id uuid not null,
  charge_id uuid references public.online_charges (id),
  action text not null check (action ~ '^[a-z][a-z_]*\.[a-z][a-z_]*$'),
  actor_id uuid not null,
  actor_role public.member_role not null,
  reason text not null,
  -- Nula só nas ações que dispensam evidência; a decisão sobre cobrança exige.
  evidence text,
  cents integer not null,
  -- Valores da comanda (`private.tab_money`), lidos na mesma transação da ação.
  values_before jsonb not null,
  values_after jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  check (action not like 'charge.%' or (charge_id is not null and evidence is not null)),
  foreign key (tab_id, establishment_id) references public.tabs (id, establishment_id)
);
create index money_actions_charge on public.money_actions (charge_id, created_at);
create index money_actions_establishment on public.money_actions (establishment_id, created_at desc);

alter table public.money_actions enable row level security;
alter table public.money_actions force row level security;
revoke all on public.money_actions from public;
do $$ begin
  execute format('create policy owner_functions on public.money_actions to %I using (true) with check (true)', current_user);
end $$;
create trigger frozen before update or delete on public.money_actions for each row execute function private.history_frozen();
create trigger frozen_truncate before truncate on public.money_actions for each statement execute function private.history_frozen();

-- "Não cobrado" continua consultado por 30 dias.
create index online_charges_followed on public.online_charges (establishment_id, state_at) where state = 'not_charged';

-- O que a decisão responderia, sem gravar nada. `cancel`: só falta tentar cancelar o Pix ainda aberto.
-- Quem chama já conferiu o papel.
create function private.resolution(target uuid, decision text, why text, evidence text, seen text) returns text
language plpgsql security definer set search_path = '' as $$
declare c public.online_charges;
begin
  select * into c from public.online_charges where id = target;
  if decision is null or decision not in ('charged', 'not_charged') then return 'bad'; end if;
  -- Resolvida, ainda sem a marca ou mudada desde que a tela foi lida.
  if c.status not in ('creating', 'pending') or not private.needs_decision(c.id) or private.charge_state(c.id) is distinct from seen then
    return 'stale';
  end if;
  if private.safe_text(why) is null or private.safe_text(evidence) is null then return 'bad'; end if;
  if decision = 'charged' then return 'ok'; end if;
  -- A última situação confirmada vale mesmo que a consulta de agora tenha falhado.
  if c.state = 'in_review' or c.confirmed_state = 'in_review' then return 'in_review'; end if;
  -- Aberto é o Pix que `begin_pix_cancel` aceita cancelar.
  if c.kind = 'pix' and c.status = 'pending' and c.mp_order_id is not null and c.review_reason is null
    and not exists (select 1 from public.charge_cancels x where x.charge_id = c.id and x.finished_at is not null) then
    return 'cancel';
  end if;
  return 'ok';
end $$;

-- Pergunta antes de consultar o Mercado Pago e de cancelar o Pix: quem não pode decidir não provoca nada.
create function public.check_resolution(est uuid, target uuid, decision text, why text, evidence text, seen text) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_role(est, 'owner', 'manager')
    or not exists (select 1 from public.online_charges where id = target and establishment_id = est) then
    return 'forbidden';
  end if;
  return private.resolution(target, decision, why, evidence, seen);
end $$;

-- `seen` é o estado que a pessoa viu ao decidir. "Cobrado" registra o pagamento; "não cobrado" libera o valor.
-- Nenhuma das duas reabre a comanda.
create function public.resolve_charge(target uuid, decision text, why text, evidence text, seen text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  c public.online_charges;
  outcome text;
  previous jsonb;
  following jsonb;
begin
  select * into c from public.online_charges where id = target;
  if not found or not private.has_role(c.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  -- Mesma ordem de travas de `move_charge`: comanda e depois cobrança.
  perform 1 from public.tabs where id = c.tab_id for update;
  select * into c from public.online_charges where id = target for update;
  -- O papel é lido de novo depois das travas.
  if not private.has_role(c.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  outcome := private.resolution(target, decision, why, evidence, seen);
  if outcome = 'cancel' then return 'stale'; end if;
  if outcome <> 'ok' then return outcome; end if;

  perform private.observe_marks(c.establishment_id, target, 'manual');
  select to_jsonb(m) into previous from private.tab_money(c.tab_id) m;
  if not private.move_charge(target, case decision when 'charged' then 'approved' else 'not_charged' end, 'manual', 'decision') then
    raise exception 'a decisão não se aplica ao estado da cobrança';
  end if;
  select to_jsonb(m) into following from private.tab_money(c.tab_id) m;
  insert into public.money_actions (establishment_id, tab_id, charge_id, action, actor_id, actor_role, reason, evidence,
    cents, values_before, values_after)
  values (c.establishment_id, c.tab_id, c.id, 'charge.' || decision, private.uid(), private.role_in(c.establishment_id),
    private.safe_text(why), private.safe_text(evidence), c.amount_cents, previous, following);
  return 'ok';
end $$;

-- As não resolvidas e, por 30 dias, as dadas como "não cobrado": um crédito tardio ainda é achado.
-- As não resolvidas vão primeiro. O resto é como antes.
create or replace function private.claim_unresolved(est uuid, hash text, target uuid, on_demand boolean, batch integer)
returns table (id uuid, establishment_id uuid, order_id text, cents integer, kind text, created_at timestamptz, mp_user_id text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare scope uuid;
begin
  if (est is null) = (hash is null) then
    raise exception 'Informe o estabelecimento ou a sessão' using errcode = '42501';
  end if;
  scope := coalesce(est, (select s.establishment_id from public.customer_sessions s where s.token_hash = hash and s.expires_at > now()));
  return query
    with due as materialized (
      select x.id from public.online_charges x
      join public.payment_accounts a on a.establishment_id = x.establishment_id and a.mp_user_id = x.mp_user_id
      where x.establishment_id = scope and (target is null or x.id = target)
        and (x.status in ('creating', 'pending') or (x.state = 'not_charged' and x.state_at > now() - interval '30 days'))
        -- Envio ainda em andamento: quem vai gravar o resultado é quem enviou.
        and not coalesce(x.state = 'creating' and x.state_at > now() - interval '60 seconds', false)
        and (x.retry_at is null or x.retry_at <= now())
        and (x.checked_at is null or x.checked_at < now() - greatest(interval '6 seconds',
          case when on_demand then interval '0' else (now() - x.created_at) / 50 end))
      order by x.status = 'ended', x.checked_at nulls first, x.created_at limit batch
      for update of x skip locked)
    update public.online_charges c set checked_at = now() from due where c.id = due.id
    returning c.id, c.establishment_id, c.mp_order_id, c.amount_cents, c.kind, c.created_at, c.mp_user_id;
end $$;

-- Contas das cobranças que ainda precisam de consulta: não resolvidas, mesmo vencidas, ou em acompanhamento.
create function private.held_accounts(est uuid) returns table (mp_user_id text)
language sql stable security definer set search_path = '' as $$
  select c.mp_user_id from public.online_charges c
  where c.establishment_id = est
    and (c.status in ('creating', 'pending') or (c.state = 'not_charged' and c.state_at > now() - interval '30 days'))
$$;

create or replace function public.remove_payment_account(est uuid) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_role(est, 'owner') then return 'forbidden'; end if;
  -- A trava espera uma cobrança que esteja nascendo com esta conta.
  perform 1 from public.payment_accounts where establishment_id = est for update;
  -- Sem a chave não dá para saber se a cobrança foi paga.
  if exists (select 1 from private.held_accounts(est)) then return 'pix_open'; end if;
  delete from public.payment_accounts where establishment_id = est;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (est, private.uid(), 'payment_account.removed', '{}'::jsonb);
  return 'ok';
end $$;

-- A mesma conta sempre pode reconectar. Outra, só sem nada a consultar.
create or replace function public.save_payment_account(est uuid, mp_user text, access text, refresh text, expires timestamptz, pub text default null)
returns text
language plpgsql security definer set search_path = '' as $$
declare connected text;
begin
  if not private.has_role(est, 'owner') then return 'forbidden'; end if;
  select a.mp_user_id into connected from public.payment_accounts a where a.establishment_id = est for update;
  if (case
    when connected is not null then connected <> mp_user and exists (select 1 from private.held_accounts(est))
    -- Sem conta conectada: só entra uma das que geraram o que ainda está em aberto.
    else exists (select 1 from private.held_accounts(est) h where h.mp_user_id is not null)
      and not exists (select 1 from private.held_accounts(est) h where h.mp_user_id = mp_user)
  end) then return 'pix_open'; end if;
  insert into public.payment_accounts (establishment_id, mp_user_id, access_token, refresh_token, expires_at, connected_by, public_key)
  values (est, mp_user, access, refresh, expires, private.uid(), pub)
  on conflict (establishment_id) do update set mp_user_id = excluded.mp_user_id, access_token = excluded.access_token,
    refresh_token = excluded.refresh_token, expires_at = excluded.expires_at, connected_at = now(),
    connected_by = excluded.connected_by, refresh_claimed_at = null, public_key = excluded.public_key;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (est, private.uid(), 'payment_account.connected', jsonb_build_object('mp_user_id', mp_user));
  return 'ok';
end $$;

-- Igual à anterior, menos a trava na linha da conta.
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
  -- A trava espera uma troca ou desconexão em andamento: a cobrança nunca nasce com uma conta que acabou de sair.
  select a.mp_user_id into account from public.payment_accounts a where a.establishment_id = s.establishment_id for share;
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

revoke execute on function private.resolution(uuid, text, text, text, text), private.held_accounts(uuid),
  public.check_resolution(uuid, uuid, text, text, text, text), public.resolve_charge(uuid, text, text, text, text) from public;
grant execute on function public.check_resolution(uuid, uuid, text, text, text, text),
  public.resolve_charge(uuid, text, text, text, text) to app_user;
