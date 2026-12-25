-- Fase 4: Pix pelo celular. O dinheiro cai na conta do Mercado Pago do próprio dono.
-- As chaves da conta chegam aqui já cifradas pela aplicação; o banco nunca vê o valor aberto.

create table public.payment_accounts (
  establishment_id uuid primary key references public.establishments (id) on delete cascade,
  mp_user_id text not null,
  access_token text not null,
  refresh_token text not null,
  expires_at timestamptz not null,
  connected_at timestamptz not null default now(),
  connected_by uuid not null,
  refresh_claimed_at timestamptz
);

create table public.pix_charges (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id),
  tab_id uuid not null references public.tabs (id),
  session_id uuid references public.customer_sessions (id) on delete set null,
  amount_cents integer not null check (amount_cents > 0),
  status text not null default 'creating' check (status in ('creating', 'pending', 'paid', 'ended')),
  mp_order_id text unique,
  qr_code text,
  expires_at timestamptz not null default now() + interval '30 minutes',
  checked_at timestamptz,
  created_at timestamptz not null default now()
);
create index pix_charges_open on public.pix_charges (establishment_id) where status = 'pending';
create index pix_charges_tab on public.pix_charges (tab_id);

do $$
declare t text;
begin
  foreach t in array array['payment_accounts', 'pix_charges'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public', t);
    execute format('create policy owner_functions on public.%I to %I using (true) with check (true)', t, current_user);
  end loop;
end $$;

-- Recebimento pelo celular não tem funcionário: quem o identifica é a cobrança.
alter table public.payments alter column created_by drop not null;
alter table public.payments add column charge_id uuid unique references public.pix_charges (id);
alter table public.payments add constraint payments_origin check (created_by is not null or charge_id is not null);

create function public.save_payment_account(est uuid, mp_user text, access text, refresh text, expires timestamptz) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_role(est, 'owner') then return 'forbidden'; end if;
  insert into public.payment_accounts (establishment_id, mp_user_id, access_token, refresh_token, expires_at, connected_by)
  values (est, mp_user, access, refresh, expires, private.uid())
  on conflict (establishment_id) do update set mp_user_id = excluded.mp_user_id, access_token = excluded.access_token,
    refresh_token = excluded.refresh_token, expires_at = excluded.expires_at, connected_at = now(),
    connected_by = excluded.connected_by, refresh_claimed_at = null;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (est, private.uid(), 'payment_account.connected', jsonb_build_object('mp_user_id', mp_user));
  return 'ok';
end $$;

create function public.remove_payment_account(est uuid) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_role(est, 'owner') then return 'forbidden'; end if;
  -- Sem a chave não dá para saber se um Pix já gerado foi pago.
  if exists (select 1 from public.pix_charges where establishment_id = est and status in ('creating', 'pending') and expires_at > now()) then
    return 'pix_open';
  end if;
  delete from public.payment_accounts where establishment_id = est;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (est, private.uid(), 'payment_account.removed', '{}'::jsonb);
  return 'ok';
end $$;

create function public.has_payment_account(est uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.has_role(est, 'owner') and exists (select 1 from public.payment_accounts where establishment_id = est)
$$;

-- Só a aplicação lê, e só recebe o texto cifrado.
create function private.payment_token(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('access', access_token, 'renew', expires_at < now() + interval '30 days')
  from public.payment_accounts where establishment_id = est
$$;

-- Uma renovação por vez: a chave de renovação é trocada a cada uso.
create function private.claim_token_renewal(est uuid) returns text
language sql security definer set search_path = '' as $$
  update public.payment_accounts set refresh_claimed_at = now()
  where establishment_id = est and (refresh_claimed_at is null or refresh_claimed_at < now() - interval '5 minutes')
  returning refresh_token
$$;

-- `previous` impede que uma renovação atrasada apague a conta que o dono acabou de conectar.
create function private.save_renewed_token(est uuid, previous text, access text, refresh text, expires timestamptz) returns void
language sql security definer set search_path = '' as $$
  update public.payment_accounts set access_token = access, refresh_token = refresh, expires_at = expires, refresh_claimed_at = null
  where establishment_id = est and refresh_token = previous
$$;

-- O cliente escolhe só em quantas partes divide; o valor sai da comanda, travada.
-- Respostas: {id, establishment, cents, ready} ou {error: 'session' | 'off' | 'waiting' | 'paid' | 'too_many'}.
create function private.start_charge(hash text, parts integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s record; t public.tabs; v record; others integer; cents integer; c public.pix_charges;
begin
  select * into s from private.session_of(hash);
  if not found then return jsonb_build_object('error', 'session'); end if;
  if not exists (select 1 from public.payment_accounts where establishment_id = s.establishment_id) then
    return jsonb_build_object('error', 'off');
  end if;
  select * into t from public.tabs where spot_id = s.spot_id and status = 'open' for update;
  if not found then return jsonb_build_object('error', 'paid'); end if;
  select * into v from private.tab_totals(t.id);
  if v.total <= v.paid then return jsonb_build_object('error', 'paid'); end if;
  -- Pix que outra pessoa do mesmo local está pagando agora não é cobrado de novo.
  select coalesce(sum(x.amount_cents), 0) into others from public.pix_charges x
    where x.tab_id = t.id and x.status in ('creating', 'pending') and x.session_id is distinct from s.session_id
      and x.created_at > now() - interval '10 minutes';
  cents := least(ceil((v.total - v.paid)::numeric / greatest(1, least(coalesce(parts, 1), 10)))::integer, v.total - v.paid - others);
  if cents <= 0 then return jsonb_build_object('error', 'waiting'); end if;
  select * into c from public.pix_charges x where x.tab_id = t.id and x.session_id = s.session_id
    and x.status = 'pending' and x.amount_cents = cents and x.expires_at > now() + interval '2 minutes' limit 1;
  if found then return jsonb_build_object('id', c.id, 'establishment', t.establishment_id, 'cents', cents, 'ready', true); end if;
  if (select count(*) from public.pix_charges x where x.tab_id = t.id and x.created_at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('error', 'too_many');
  end if;
  insert into public.pix_charges (establishment_id, tab_id, session_id, amount_cents)
  values (t.establishment_id, t.id, s.session_id, cents) returning * into c;
  return jsonb_build_object('id', c.id, 'establishment', c.establishment_id, 'cents', cents, 'ready', false);
end $$;

create function private.charge_created(target uuid, order_id text, code text) returns void
language sql security definer set search_path = '' as $$
  update public.pix_charges set status = 'pending', mp_order_id = order_id, qr_code = code where id = target and status = 'creating'
$$;

create function private.charge_ended(target uuid) returns void
language sql security definer set search_path = '' as $$
  update public.pix_charges set status = 'ended' where id = target and status in ('creating', 'pending')
$$;

-- Pix em aberto que já pode ser consultado, espaçando as consultas dos mais antigos.
-- Quem chama já foi conferido: equipe pelo id do lugar, cliente pela sessão.
create function private.claim_charges(est uuid, hash text) returns table (id uuid, establishment_id uuid, order_id text, cents integer)
language sql security definer set search_path = '' as $$
  update public.pix_charges c set checked_at = now()
  where c.id in (
    select x.id from public.pix_charges x
    where x.establishment_id = coalesce(est, (select s.establishment_id from private.session_of(hash) s)) and x.status = 'pending'
      and (x.checked_at is null or x.checked_at < now() - greatest(interval '6 seconds', (now() - x.created_at) / 50))
    order by x.checked_at nulls first limit 5 for update skip locked)
  returning c.id, c.establishment_id, c.mp_order_id, c.amount_cents
$$;

-- Registra o que o Mercado Pago confirmou, uma vez só, mesmo que a comanda já tenha fechado.
create function private.charge_paid(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.pix_charges;
begin
  select * into c from public.pix_charges where id = target;
  if not found then return; end if;
  -- Mesma ordem de travas de quem recebe na mão: primeiro a comanda.
  perform 1 from public.tabs where id = c.tab_id for update;
  update public.pix_charges set status = 'paid' where id = target and status <> 'paid';
  if not found then return; end if;
  insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, charge_id)
  values (c.establishment_id, c.tab_id, 'pix', c.amount_cents, c.id, c.id);
  if exists (select 1 from public.tabs where id = c.tab_id and status = 'open') then perform private.close_if_paid(c.tab_id); end if;
end $$;

-- A sessão do cliente acabou porque a conta foi paga (e não por tempo).
create function private.session_paid(hash text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.customer_sessions s join public.tabs t on t.spot_id = s.spot_id
    where s.token_hash = hash and t.status = 'closed' and t.closed_at = s.expires_at)
$$;

create or replace function private.customer_tab(hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('billRequested', t.bill_requested_at is not null,
    'subtotal', v.subtotal, 'service', v.service, 'total', v.total, 'paid', v.paid,
    'pix', exists (select 1 from public.payment_accounts a where a.establishment_id = t.establishment_id),
    'charge', (select jsonb_build_object('code', c.qr_code, 'cents', c.amount_cents) from public.pix_charges c
      where c.tab_id = t.id and c.session_id = s.session_id and c.status = 'pending' and c.expires_at > now()
      order by c.created_at desc limit 1))
  from private.session_of(hash) s
  join public.tabs t on t.spot_id = s.spot_id and t.status = 'open'
  cross join lateral private.tab_totals(t.id) v
$$;

-- Tirar da conta um Pix que caiu de verdade esconderia dinheiro: devolução é feita no Mercado Pago.
create or replace function public.void_payment(target uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare p public.payments; t public.tabs;
begin
  select * into p from public.payments where id = target;
  if p.id is null or p.charge_id is not null or not private.has_role(p.establishment_id, 'owner', 'manager') then return 'forbidden'; end if;
  t := private.lock_tab(p.tab_id);
  if t.status <> 'open' then return 'stale'; end if;
  update public.payments set voided_at = now(), voided_by = private.uid() where id = target and voided_at is null;
  if not found then return 'stale'; end if;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (p.establishment_id, private.uid(), 'payment.voided', jsonb_build_object('payment_id', target, 'cents', p.amount_cents));
  return 'ok';
end $$;

-- Igual à anterior, mais 'online': o Pix do celular não foi recebido por um funcionário.
create or replace function public.list_tabs(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'spot', t.spot_name, 'status', t.status, 'waived', t.service_waived,
      'billRequested', t.bill_requested_at is not null,
      'opened', to_char(t.opened_at at time zone 'America/Bahia', 'HH24:MI'),
      'subtotal', v.subtotal, 'service', v.service, 'total', v.total, 'paid', v.paid,
      'items', coalesce((select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity,
            'cents', i.unit_price_cents * i.quantity) order by o.number, i.product_name, i.id)
          from public.orders o join public.order_items i on i.order_id = o.id
          where o.tab_id = t.id and o.status <> 'cancelled'), '[]'::jsonb),
      'payments', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'method', p.method, 'cents', p.amount_cents, 'online', p.charge_id is not null,
            'by', (select f.username from public.profiles f where f.user_id = p.created_by)) order by p.created_at)
          from public.payments p where p.tab_id = t.id and p.voided_at is null), '[]'::jsonb))
    order by t.status desc, t.bill_requested_at nulls last, t.opened_at), '[]'::jsonb)
  from public.tabs t cross join lateral private.tab_totals(t.id) v
  where t.establishment_id = est and private.has_role(est, 'owner', 'manager', 'cashier', 'waiter')
    and (t.status = 'open' or t.closed_at > now() - interval '12 hours')
$$;

revoke execute on function public.save_payment_account(uuid, text, text, text, timestamptz), public.remove_payment_account(uuid),
  public.has_payment_account(uuid), private.payment_token(uuid), private.claim_token_renewal(uuid),
  private.save_renewed_token(uuid, text, text, text, timestamptz), private.start_charge(text, integer),
  private.charge_created(uuid, text, text), private.charge_ended(uuid), private.claim_charges(uuid, text),
  private.charge_paid(uuid), private.session_paid(text) from public;
grant execute on function public.save_payment_account(uuid, text, text, text, timestamptz), public.remove_payment_account(uuid),
  public.has_payment_account(uuid) to app_user;
grant execute on function private.payment_token(uuid), private.claim_token_renewal(uuid),
  private.save_renewed_token(uuid, text, text, text, timestamptz), private.start_charge(text, integer),
  private.charge_created(uuid, text, text), private.charge_ended(uuid), private.claim_charges(uuid, text),
  private.charge_paid(uuid), private.session_paid(text) to app_server;
