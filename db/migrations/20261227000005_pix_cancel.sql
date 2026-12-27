-- Cancelamento e estorno só por dono ou gerente, com os limites de dia e caixa, e cancelamento de Pix
-- (RF-25, RF-30, RF-45, K1, K2). Vale em todos os níveis de proteção.
-- As assinaturas antigas continuam existindo, mas sem justificativa não anulam venda nem recebimento:
-- voltar o app não devolve a permissão.

-- Texto livre que vai para o histórico: de 10 a 500 caracteres e sem sequência com formato de cartão, CPF ou CNPJ.
-- Nulo quando o texto não serve.
create function private.safe_text(value text) returns text
language sql immutable set search_path = '' as $$
  select case when char_length(btrim(value)) between 10 and 500
    -- 11 ou mais dígitos, soltos ou separados por 1 espaço, ponto, barra ou hífen; e o CNPJ com letras.
    and value !~ '\d([ ./-]?\d){10,}'
    and value !~* '[0-9a-z]{2}\.[0-9a-z]{3}\.[0-9a-z]{3}/[0-9a-z]{4}-\d{2}'
    then btrim(value) end
$$;

-- Data civil da barraca, pelo relógio do banco no momento da chamada (e não no início da transação):
-- quem chama já travou o que vai mudar. Não há fuso configurável por estabelecimento; vale o padrão da SPEC.
create function private.is_today(moment timestamptz) returns boolean
language sql volatile set search_path = '' as $$
  select coalesce((moment at time zone 'America/Sao_Paulo')::date = (clock_timestamp() at time zone 'America/Sao_Paulo')::date, false)
$$;

-- Anular venda: o dono sempre; o gerente, só no dia da venda.
create function private.may_cancel(est uuid, sold_at timestamptz) returns boolean
language sql volatile security definer set search_path = '' as $$
  select private.has_role(est, 'owner') or (private.has_role(est, 'manager') and private.is_today(sold_at))
$$;

-- Estornar recebimento: o dono sempre; o gerente, só no dia e com o caixa original aberto.
-- A trava no caixa espera um fechamento em andamento e impede outro até o fim desta transação.
create function private.may_refund(est uuid, paid_at timestamptz, cash uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare closed timestamptz;
begin
  if private.has_role(est, 'owner') then return true; end if;
  select c.closed_at into closed from public.cash_sessions c where c.id = cash and c.establishment_id = est for share;
  if not found or closed is not null then return false; end if;
  return private.has_role(est, 'manager') and private.is_today(paid_at);
end $$;

-- Uma linha por decisão sobre dinheiro, concedida ou recusada. Só códigos, ids, valores e a justificativa validada.
create function private.log_money(est uuid, action text, details jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (est, private.uid(), action, details || jsonb_build_object('role', private.role_in(est)))
$$;

-- As linhas com `result` são as decisões: não se alteram nem se apagam.
create function private.history_frozen() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'o histórico de decisões não é alterado nem apagado';
end $$;
create trigger frozen before update or delete on public.audit_log
  for each row when (old.details ? 'result') execute function private.history_frozen();
create trigger frozen_truncate before truncate on public.audit_log
  for each statement execute function private.history_frozen();

create function public.cancel_order(target uuid, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders := private.lock_order(target);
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

create or replace function public.cancel_order(target uuid) returns text
language sql security definer set search_path = '' as $$
  select public.cancel_order(target, null::text)
$$;

create function public.reject_order(target uuid, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders := private.lock_order(target);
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

create or replace function public.reject_order(target uuid) returns text
language sql security definer set search_path = '' as $$
  select public.reject_order(target, null::text)
$$;

-- Manter o pedido não mexe em dinheiro e continua do salão. Aprovar o cancelamento anula a venda.
create function public.decide_cancel(target uuid, approve boolean, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  o public.orders := private.lock_order(target);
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

create or replace function public.decide_cancel(target uuid, approve boolean) returns text
language sql security definer set search_path = '' as $$
  select public.decide_cancel(target, approve, null::text)
$$;

-- O cliente só solicita: nem o pedido ainda pendente sai da conta sem a gestão (K1).
create or replace function private.ask_cancel(hash text, target uuid, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  if why is null or why not in ('mistake', 'late', 'gave_up') then return 'bad'; end if;
  select x.* into o from public.orders x join public.customer_sessions c on c.id = x.session_id
    join public.establishments e on e.id = x.establishment_id and e.status = 'active'
    where x.id = target and c.token_hash = hash and c.expires_at > now();
  if not found then return 'session'; end if;
  perform private.approve_due(o.establishment_id);
  select * into o from public.orders where id = target for update;
  if o.status in ('delivered', 'cancelled') then return 'stale'; end if;
  if exists (select 1 from public.cancel_requests r where r.order_id = target) then return 'ok'; end if;
  if exists (select 1 from public.deliveries d where d.order_id = target and d.status <> 'waiting') then return 'out'; end if;
  insert into public.cancel_requests (order_id, establishment_id, reason, status) values (target, o.establishment_id, why, 'waiting');
  return 'ok';
end $$;

create function public.void_payment(target uuid, why text) returns text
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
    when t.status <> 'open' or p.voided_at is not null then 'stale'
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

create or replace function public.void_payment(target uuid) returns text
language sql security definer set search_path = '' as $$
  select public.void_payment(target, null::text)
$$;

-- Uma autorização de cancelamento de Pix: vale para esta cobrança, uma vez, e recebe o resultado uma vez.
create table public.charge_cancels (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id),
  tab_id uuid not null,
  charge_id uuid not null references public.online_charges (id),
  actor_id uuid not null,
  actor_role public.member_role not null,
  reason text not null,
  cents integer not null,
  -- Sessão do cliente que gerou o Pix, quando conhecida.
  requester uuid,
  before_state text,
  after_state text,
  result text check (result in ('ok', 'paid', 'waiting')),
  created_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  foreign key (tab_id, establishment_id) references public.tabs (id, establishment_id),
  check ((result is null) = (finished_at is null))
);
-- Uma tentativa em andamento por cobrança.
create unique index charge_cancels_open on public.charge_cancels (charge_id) where finished_at is null;
create index charge_cancels_charge on public.charge_cancels (charge_id, created_at);

alter table public.charge_cancels enable row level security;
alter table public.charge_cancels force row level security;
revoke all on public.charge_cancels from public;
do $$ begin
  execute format('create policy owner_functions on public.charge_cancels to %I using (true) with check (true)', current_user);
end $$;

-- Só o preenchimento do resultado muda uma linha.
create function private.charge_cancels_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.finished_at is null and new.finished_at is not null
    and (new.id, new.establishment_id, new.tab_id, new.charge_id, new.actor_id, new.actor_role, new.reason, new.cents,
      new.requester, new.before_state, new.created_at) is not distinct from
    (old.id, old.establishment_id, old.tab_id, old.charge_id, old.actor_id, old.actor_role, old.reason, old.cents,
      old.requester, old.before_state, old.created_at) then
    return new;
  end if;
  raise exception 'o histórico de decisões não é alterado nem apagado';
end $$;
create trigger guard before update on public.charge_cancels for each row execute function private.charge_cancels_guard();
create trigger frozen before delete on public.charge_cancels for each row execute function private.history_frozen();
create trigger frozen_truncate before truncate on public.charge_cancels for each statement execute function private.history_frozen();

-- Autoriza um cancelamento. Com `go`, o servidor chama o Mercado Pago fora da transação e conclui.
-- Não depende do dia nem do caixa: o Pix ainda não é dinheiro recebido.
create function public.begin_pix_cancel(est uuid, target uuid, why text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c public.online_charges;
  outcome text;
  attempt uuid;
begin
  if private.has_role(est, 'owner', 'manager') then
    select * into c from public.online_charges where id = target and establishment_id = est;
    if found then
      -- Mesma ordem de travas de `move_charge`: comanda e depois cobrança.
      perform 1 from public.tabs where id = c.tab_id for update;
      select * into c from public.online_charges where id = target for update;
    end if;
  end if;
  -- O papel é lido de novo depois das travas.
  outcome := case
    when not private.has_role(est, 'owner', 'manager') then 'forbidden'
    when c.id is null or c.kind <> 'pix' then 'stale'
    when c.status = 'paid' then 'paid'
    -- Sem número da ordem não há o que cancelar; marca de ordem repetida ou estorno pede resolução manual.
    when c.status <> 'pending' or c.mp_order_id is null or c.review_reason is not null then 'stale'
    when private.safe_text(why) is null then 'bad'
    else 'go' end;
  if outcome = 'go' then
    -- Quem não voltou em 60 s não volta mais (o prazo das chamadas é bem menor).
    update public.charge_cancels x set result = 'waiting', after_state = c.state, finished_at = clock_timestamp()
      where x.charge_id = target and x.finished_at is null and x.created_at < clock_timestamp() - interval '60 seconds';
    insert into public.charge_cancels (establishment_id, tab_id, charge_id, actor_id, actor_role, reason, cents, requester, before_state)
    values (est, c.tab_id, c.id, private.uid(), private.role_in(est), private.safe_text(why), c.amount_cents, c.session_id, c.state)
    on conflict (charge_id) where finished_at is null do nothing
    returning id into attempt;
    if attempt is null then outcome := 'waiting'; end if;
  end if;
  if outcome <> 'go' and exists (select 1 from public.establishments e where e.id = est) then
    perform private.log_money(est, 'pix.cancel_denied', jsonb_build_object('charge_id', target, 'cents', c.amount_cents,
      'requester', c.session_id, 'reason', private.safe_text(why), 'result', outcome, 'before', c.state, 'after', c.state));
  end if;
  if outcome <> 'go' then return jsonb_build_object('result', outcome); end if;
  return jsonb_build_object('result', 'go', 'attempt', attempt, 'charge', c.id, 'order', c.mp_order_id, 'cents', c.amount_cents,
    'kind', c.kind, 'account', c.mp_user_id);
end $$;

-- Grava o que o Mercado Pago provou sobre uma tentativa autorizada. Só o servidor chama.
-- O papel não é conferido de novo aqui: a prova é um fato, e recusá-la deixaria o valor preso.
create function private.finish_pix_cancel(attempt uuid, outcome text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  a public.charge_cancels;
  c public.online_charges;
  answer text;
begin
  if outcome is null or outcome not in ('cancelled', 'expired', 'refused', 'approved', 'waiting') then
    raise exception 'resultado de cancelamento inválido';
  end if;
  select * into a from public.charge_cancels where id = attempt;
  if not found then return 'stale'; end if;
  perform 1 from public.tabs where id = a.tab_id for update;
  select * into a from public.charge_cancels where id = attempt for update;
  if a.finished_at is not null then return a.result; end if;
  if outcome <> 'waiting' then perform private.move_charge(a.charge_id, outcome, 'on_demand'); end if;
  select * into c from public.online_charges where id = a.charge_id;
  answer := case c.status when 'paid' then 'paid' when 'ended' then 'ok' else 'waiting' end;
  update public.charge_cancels set result = answer, after_state = c.state, finished_at = clock_timestamp() where id = attempt;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (a.establishment_id, a.actor_id, 'pix.cancel', jsonb_build_object('charge_id', a.charge_id, 'attempt_id', a.id,
    'cents', a.cents, 'role', a.actor_role, 'requester', a.requester, 'reason', a.reason, 'result', answer,
    'before', a.before_state, 'after', c.state));
  return answer;
end $$;

revoke execute on function private.safe_text(text), private.is_today(timestamptz), private.may_cancel(uuid, timestamptz),
  private.may_refund(uuid, timestamptz, uuid), private.log_money(uuid, text, jsonb), private.history_frozen(),
  private.charge_cancels_guard(), private.finish_pix_cancel(uuid, text),
  public.cancel_order(uuid, text), public.reject_order(uuid, text), public.decide_cancel(uuid, boolean, text),
  public.void_payment(uuid, text), public.begin_pix_cancel(uuid, uuid, text) from public;
grant execute on function public.cancel_order(uuid, text), public.reject_order(uuid, text), public.decide_cancel(uuid, boolean, text),
  public.void_payment(uuid, text), public.begin_pix_cancel(uuid, uuid, text) to app_user;
grant execute on function private.finish_pix_cancel(uuid, text) to app_server;
