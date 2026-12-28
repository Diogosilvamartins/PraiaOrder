-- Demais reversões: baixa, recuperação presencial e desfecho de excedente (RF-24, RF-33, RF-43, RF-44, RF-45 e
-- RNF-05). Vale em todos os níveis de proteção. Só acrescenta colunas nulas e 1 função, e redefine funções.
-- Voltar o app tira só a ação de reverter os novos tipos; o que já foi revertido continua valendo.

-- Nada se altera nem se apaga: desfazer é um lançamento novo, que aponta para o que desfaz.
alter table public.tab_debt_moves
  add column reverts_move bigint references public.tab_debt_moves (id),
  drop constraint tab_debt_moves_kind_check,
  add constraint tab_debt_moves_kind_check check (kind in ('released', 'reverted', 'refunded', 'payment',
    'payment_voided', 'written_off', 'write_off_reverted', 'recovery', 'recovery_voided'));
create unique index tab_debt_moves_reverted on public.tab_debt_moves (reverts_move) where reverts_move is not null;

alter table public.tab_excess_moves
  drop constraint tab_excess_moves_kind_check,
  add constraint tab_excess_moves_kind_check check (kind in
    ('opened', 'changed', 'extinct', 'returned', 'destined', 'returned_reverted', 'destined_reverted'));

-- A devolução desfeita ganha uma segunda linha, igual, com `reverses`: as duas deixam de contar.
alter table public.payment_returns add column reverses uuid references public.payment_returns (id);
create unique index payment_returns_reversed on public.payment_returns (reverses) where reverses is not null;

-- As devoluções que valem.
create function private.standing_returns(target uuid) returns setof public.payment_returns
language sql stable security definer set search_path = '' as $$
  select r.* from public.payment_returns r
  where r.tab_id = target and r.reverses is null
    and not exists (select 1 from public.payment_returns x where x.reverses = r.id)
$$;

-- Igual à anterior, só com as devoluções que valem.
create or replace function private.tab_returns(target uuid) returns table (payment_id uuid, cents integer)
language sql stable security definer set search_path = '' as $$
  with r as (
    select x.payment_id,
      coalesce(sum(x.cents) filter (where x.source = 'mercado_pago'), 0) as confirmed,
      coalesce(sum(x.cents) filter (where x.source = 'manual' and x.method = 'mercado_pago'), 0) as claimed,
      coalesce(sum(x.cents) filter (where x.source = 'manual' and x.method <> 'mercado_pago'), 0) as other
    from private.standing_returns(target) x where x.mp_order_id is null group by x.payment_id)
  select r.payment_id, (r.other + greatest(r.confirmed, r.claimed))::integer from r where r.payment_id is not null
  union all
  select null::uuid, (r.other + greatest(0, r.claimed
      - (select coalesce(sum(greatest(0, y.confirmed - y.claimed)), 0) from r y where y.payment_id is not null)))::integer
    from r where r.payment_id is null
$$;

-- Igual à anterior, sem a destinação desfeita.
create or replace function private.tab_settled(target uuid, out returned integer, out destined integer)
language sql stable security definer set search_path = '' as $$
  select
    (select coalesce(sum(r.cents), 0)::integer from private.tab_returns(target) r),
    (select coalesce(-sum(m.cents), 0)::integer from public.tab_excess_moves m
      join public.tab_excess e on e.id = m.excess_id
      where m.tab_id = target and m.kind in ('destined', 'destined_reverted') and e.mp_order_id is null)
$$;

-- Igual à anterior: devolução desfeita não impede anular o recebimento.
create or replace function private.payment_settled(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.payments p cross join lateral private.standing_returns(p.tab_id) r
      where p.id = target and r.payment_id = p.id)
    or coalesce((select v.paid < p.amount_cents from public.payments p cross join lateral private.tab_totals(p.tab_id) v
      where p.id = target and p.voided_at is null), false)
$$;

-- Baixas que valem, numa classificação.
create function private.written_off(target uuid, category text) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(m.written_off_cents), 0)::integer from public.tab_debt_moves m
  where m.tab_id = target and m.kind = 'written_off' and m.classification = category
    and not exists (select 1 from public.tab_debt_moves x where x.reverts_move = m.id)
$$;

-- Igual à anterior, com 1 mudança: anular uma recuperação só volta a baixar o que ainda cabe numa baixa que vale.
-- O que era de uma baixa revertida volta a ficar pendente.
create or replace function private.debt_payment() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  debt uuid;
  came_in boolean;
  rest integer;
  part integer;
  s record;
  w record;
begin
  select id into debt from public.tab_debts where tab_id = new.tab_id;
  if not found then return null; end if;
  if tg_op = 'INSERT' then
    came_in := new.voided_at is null;
  elsif (old.voided_at is null) = (new.voided_at is null) then
    return null;
  else
    came_in := new.voided_at is null;
  end if;

  if not came_in then
    for w in
      select m.classification, sum(m.cents)::integer as cents, -sum(m.written_off_cents)::integer as recovered
      from public.tab_debt_moves m where m.payment_id = new.id
      group by m.classification having sum(m.cents) <> 0 or sum(m.written_off_cents) <> 0
    loop
      part := case when w.classification is null then 0 else greatest(0, least(w.recovered,
        private.written_off(new.tab_id, w.classification)
        - (select coalesce(sum(m.written_off_cents), 0)::integer from public.tab_debt_moves m
          where m.tab_id = new.tab_id and m.classification = w.classification))) end;
      insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, written_off_cents, classification, payment_id, actor_id)
      values (new.establishment_id, debt, new.tab_id,
        case when w.classification is null then 'payment_voided' else 'recovery_voided' end,
        -w.cents + coalesce(w.recovered, 0) - part, part, case when part <> 0 then w.classification end, new.id, private.uid());
    end loop;
    -- Recebido antes de a pendência existir: não há lançamento para desfazer.
    if not exists (select 1 from public.tab_debt_moves m where m.payment_id = new.id) then
      insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, payment_id, actor_id)
      values (new.establishment_id, debt, new.tab_id, 'payment_voided', new.amount_cents, new.id, private.uid());
    end if;
    return null;
  end if;

  -- Como estava antes deste pagamento.
  select x.* into s from private.tab_totals(new.tab_id) v
  cross join lateral private.debt_split(new.tab_id, greatest(0, v.total - (v.paid - new.amount_cents))) x;
  rest := new.amount_cents - least(new.amount_cents, s.pending);
  for w in
    select m.classification from public.tab_debt_moves m
    where m.tab_id = new.tab_id and m.classification is not null and (new.charge_id is not null or m.classification = 'prejuizo')
    group by m.classification order by min(m.id)
  loop
    part := least(rest, case w.classification when 'prejuizo' then s.loss else s.courtesy end);
    continue when part <= 0;
    insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, written_off_cents, classification, payment_id, actor_id)
    values (new.establishment_id, debt, new.tab_id, 'recovery', 0, -part, w.classification, new.id, private.uid());
    rest := rest - part;
  end loop;
  -- O que não saiu de um valor baixado é recebimento comum, inclusive o que passar do devido.
  part := least(new.amount_cents, s.pending) + rest;
  if part > 0 then
    insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, payment_id, actor_id)
    values (new.establishment_id, debt, new.tab_id, 'payment', -part, new.id, private.uid());
  end if;
  return null;
end $$;

-- Desfaz o efeito de uma decisão registrada: cobrança, baixa, recebimento de pendência ou desfecho de excedente.
-- O registro original permanece e a reversão não se reverte. Não reabre comanda.
-- O lançamento de cada decisão é o último do seu tipo na comanda até a hora do registro: os dois são gravados na
-- mesma transação, com a comanda travada, o que vale também para o que foi decidido antes desta migração.
create or replace function public.revert_action(target uuid, why text, evidence text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  a public.money_actions;
  c public.online_charges;
  t public.tabs;
  p public.payments;
  w public.tab_debt_moves;
  m public.tab_excess_moves;
  e public.tab_excess;
  r public.payment_returns;
  decided text;
  back text;
  previous jsonb;
  following jsonb;
  moved integer;
  owed integer;
  debt uuid;
begin
  select * into a from public.money_actions where id = target;
  if not found or not private.has_role(a.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  if a.action not in ('charge.charged', 'charge.not_charged', 'debt.write_off', 'debt.receive', 'excess.returned',
    'excess.destined') then return 'bad'; end if;
  -- Mesma ordem de travas de sempre: comanda e depois cobrança, excedente ou pagamento.
  select * into t from public.tabs where id = a.tab_id for update;
  if a.action like 'charge.%' then
    select * into c from public.online_charges where id = a.charge_id for update;
  end if;
  -- O papel é lido de novo depois das travas.
  if not private.has_role(a.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  if exists (select 1 from public.money_actions x where x.reverts = target) then return 'stale'; end if;

  -- O que há para desfazer. `moved` é o valor que volta.
  if a.action like 'charge.%' then
    if not coalesce(case a.action
        when 'charge.charged' then c.state = 'approved' and c.confirmed_state is distinct from 'approved'
        else c.state = 'not_charged' end, false)
      or exists (select 1 from public.payments x where x.charge_id = c.id and private.payment_settled(x.id)) then
      return 'stale';
    end if;
    select * into p from public.payments where charge_id = c.id and voided_at is null for update;
    moved := c.amount_cents;
  elsif a.action = 'debt.write_off' then
    select * into w from public.tab_debt_moves x
    where x.tab_id = a.tab_id and x.kind = 'written_off' and x.created_at <= a.created_at order by x.id desc limit 1;
    -- A recuperação consome primeiro a baixa mais antiga: o que resta é das mais novas.
    select greatest(0, least(w.written_off_cents, coalesce(sum(x.written_off_cents), 0)
        - (select coalesce(sum(y.written_off_cents), 0) from public.tab_debt_moves y
          where y.tab_id = a.tab_id and y.kind = 'written_off' and y.classification = w.classification and y.id > w.id
            and not exists (select 1 from public.tab_debt_moves z where z.reverts_move = y.id))))::integer
      into moved from public.tab_debt_moves x where x.tab_id = a.tab_id and x.classification = w.classification;
    if moved = 0 then return 'stale'; end if;
  elsif a.action = 'debt.receive' then
    select * into p from public.payments where id = (select x.payment_id from public.tab_debt_moves x
      where x.tab_id = a.tab_id and x.kind in ('payment', 'recovery') and x.created_at <= a.created_at
      order by x.id desc limit 1) for update;
    if p.voided_at is not null or private.payment_settled(p.id) then return 'stale'; end if;
    moved := p.amount_cents;
  else
    decided := split_part(a.action, '.', 2);
    select * into m from public.tab_excess_moves x
    where x.tab_id = a.tab_id and x.kind = decided and x.created_at <= a.created_at order by x.id desc limit 1;
    select * into e from public.tab_excess where id = m.excess_id for update;
    moved := -m.cents;
    if decided = 'returned' then
      select * into r from public.payment_returns x
      where x.excess_id = e.id and x.source = 'manual' and x.reverses is null and x.created_at <= a.created_at
      order by x.created_at desc limit 1;
    end if;
  end if;

  -- Anular o recebimento, ou desfazer a devolução, tem os limites de qualquer estorno (K2): o gerente, só no dia
  -- e com o caixa original aberto. Sem recebimento comprovado, a devolução é do dono.
  if not (case
      when p.id is not null then private.may_refund(a.establishment_id, p.created_at, p.cash_session_id)
      when r.id is null then true
      when r.payment_id is null then private.has_role(a.establishment_id, 'owner')
      else (select private.may_refund(a.establishment_id, x.created_at, x.cash_session_id)
        from public.payments x where x.id = r.payment_id) end) then
    perform private.log_money(a.establishment_id,
      case when r.id is null then 'payment.void_denied' else 'excess.revert_denied' end,
      jsonb_build_object('payment_id', coalesce(p.id, r.payment_id), 'cents', moved,
        'cash_session_id', coalesce(p.cash_session_id, r.cash_session_id), 'reason', private.safe_text(why),
        'result', 'forbidden', 'before', case when r.id is null then 'received' else 'returned' end,
        'after', case when r.id is null then 'received' else 'returned' end));
    return 'forbidden';
  end if;
  if private.safe_text(why) is null or private.safe_text(evidence) is null then return 'bad'; end if;
  select to_jsonb(x) into previous from private.tab_money(a.tab_id) x;

  if a.action like 'charge.%' then
    back := case
      when c.mp_order_id is null then 'uncertain'
      when c.kind = 'pix' then 'waiting_pix'
      when (select h.from_state from public.charge_events h where h.charge_id = c.id and h.origin = 'manual' and h.to_state = c.state
        order by h.id desc limit 1) = 'in_review' then 'in_review'
      else 'uncertain' end;
    if not private.move_charge(c.id, back, 'manual', 'reverted') then
      raise exception 'a reversão não se aplica ao estado da cobrança';
    end if;
    -- O saldo por estorno que o pagamento da decisão tinha coberto volta a ser saldo por estorno.
    update public.tabs x set refund_due_cents = greatest(0, least(
        x.refund_due_cents + (a.values_before ->> 'refund_due')::integer - (a.values_after ->> 'refund_due')::integer,
        v.total - v.paid))
    from private.tab_totals(a.tab_id) v
    where x.id = a.tab_id and x.status = 'open'
      and (a.values_before ->> 'refund_due')::integer > (a.values_after ->> 'refund_due')::integer;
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
  elsif a.action = 'debt.write_off' then
    insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, written_off_cents, classification,
      reverts_move, actor_id, actor_role, reason, evidence)
    values (w.establishment_id, w.debt_id, w.tab_id, 'write_off_reverted', moved, -moved, w.classification, w.id,
      private.uid(), private.role_in(a.establishment_id), private.safe_text(why), private.safe_text(evidence));
  elsif a.action = 'debt.receive' then
    update public.payments set voided_at = now(), voided_by = private.uid() where id = p.id;
    perform private.sync_excess(a.tab_id);
  else
    -- Já há outro excedente aberto na comanda (só 1 por vez): o valor volta para ele.
    if e.mp_order_id is null then
      select * into e from public.tab_excess x where x.tab_id = a.tab_id and x.mp_order_id is null
      order by (x.status = 'open') desc, (x.id = e.id) desc limit 1 for update;
    end if;
    update public.tab_excess x set cents = x.cents + moved, status = 'open', closed_at = null where x.id = e.id;
    insert into public.tab_excess_moves (establishment_id, excess_id, tab_id, kind, cents, actor_id, actor_role, reason, evidence)
    values (e.establishment_id, e.id, a.tab_id, decided || '_reverted', moved, private.uid(),
      private.role_in(a.establishment_id), private.safe_text(why), private.safe_text(evidence));
    if r.id is not null then
      insert into public.payment_returns (establishment_id, tab_id, excess_id, payment_id, mp_order_id, cents, method,
        returned_on, cash_session_id, reason, evidence, created_by, reverses)
      values (r.establishment_id, r.tab_id, r.excess_id, r.payment_id, r.mp_order_id, r.cents, r.method,
        r.returned_on, r.cash_session_id, private.safe_text(why), private.safe_text(evidence), private.uid(), r.id);
    end if;
    update public.tabs x set refund_due_cents = greatest(0, least(x.refund_due_cents, v.total - v.paid))
    from private.tab_totals(a.tab_id) v where x.id = a.tab_id and x.refund_due_cents > 0;
    perform private.sync_excess(a.tab_id);
  end if;

  select to_jsonb(x) into following from private.tab_money(a.tab_id) x;
  insert into public.money_actions (establishment_id, tab_id, charge_id, action, actor_id, actor_role, reason, evidence,
    cents, values_before, values_after, reverts)
  values (a.establishment_id, a.tab_id, a.charge_id, split_part(a.action, '.', 1) || '.reverted', private.uid(),
    private.role_in(a.establishment_id), private.safe_text(why), private.safe_text(evidence), moved, previous,
    following, target);
  return 'ok';
end $$;

-- Os valores da comanda antes e depois da reversão do registro `target`, para a tela. Só dono ou gerente.
create function public.reversal_values(target uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('before', a.values_before, 'after', a.values_after)
  from public.money_actions a
  where a.reverts = target and private.has_role(a.establishment_id, 'owner', 'manager')
$$;

revoke execute on function private.standing_returns(uuid), private.written_off(uuid, text),
  public.reversal_values(uuid) from public;
grant execute on function public.reversal_values(uuid) to app_user;
