-- Fase 4: cartão de crédito e débito pelo celular, na página do próprio Mercado Pago.
-- O número do cartão nunca passa por este sistema: aqui só fica o endereço da cobrança.

alter table public.pix_charges rename to online_charges;
alter index public.pix_charges_open rename to online_charges_open;
alter index public.pix_charges_tab rename to online_charges_tab;
alter table public.online_charges add column kind text not null default 'pix' check (kind in ('pix', 'card'));
alter table public.online_charges add column checkout_url text;

drop function private.start_charge(text, integer);
drop function private.charge_created(uuid, text, text);

-- O cliente escolhe só em quantas partes divide; o valor sai da comanda, travada.
-- Respostas: {id, establishment, cents, ready} ou {error: 'session' | 'off' | 'waiting' | 'paid' | 'too_many'}.
create function private.start_charge(hash text, parts integer, pay_kind text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s record; t public.tabs; v record; others integer; cents integer; c public.online_charges;
begin
  if pay_kind not in ('pix', 'card') or pay_kind is null then raise exception 'meio de pagamento inválido'; end if;
  select * into s from private.session_of(hash);
  if not found then return jsonb_build_object('error', 'session'); end if;
  if not exists (select 1 from public.payment_accounts where establishment_id = s.establishment_id) then
    return jsonb_build_object('error', 'off');
  end if;
  select * into t from public.tabs where spot_id = s.spot_id and status = 'open' for update;
  if not found then return jsonb_build_object('error', 'paid'); end if;
  select * into v from private.tab_totals(t.id);
  if v.total <= v.paid then return jsonb_build_object('error', 'paid'); end if;
  -- O que outra pessoa do mesmo local está pagando agora não é cobrado de novo.
  select coalesce(sum(x.amount_cents), 0) into others from public.online_charges x
    where x.tab_id = t.id and x.status in ('creating', 'pending') and x.session_id is distinct from s.session_id
      and x.created_at > now() - interval '10 minutes';
  cents := least(ceil((v.total - v.paid)::numeric / greatest(1, least(coalesce(parts, 1), 10)))::integer, v.total - v.paid - others);
  if cents <= 0 then return jsonb_build_object('error', 'waiting'); end if;
  select * into c from public.online_charges x where x.tab_id = t.id and x.session_id = s.session_id
    and x.kind = pay_kind and x.status = 'pending' and x.amount_cents = cents and x.expires_at > now() + interval '2 minutes' limit 1;
  if found then return jsonb_build_object('id', c.id, 'establishment', t.establishment_id, 'cents', cents, 'ready', true, 'url', c.checkout_url); end if;
  if (select count(*) from public.online_charges x where x.tab_id = t.id and x.created_at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('error', 'too_many');
  end if;
  insert into public.online_charges (establishment_id, tab_id, session_id, amount_cents, kind)
  values (t.establishment_id, t.id, s.session_id, cents, pay_kind) returning * into c;
  return jsonb_build_object('id', c.id, 'establishment', c.establishment_id, 'cents', cents, 'ready', false);
end $$;

create function private.charge_created(target uuid, order_id text, code text, url text) returns void
language sql security definer set search_path = '' as $$
  update public.online_charges set status = 'pending', mp_order_id = order_id, qr_code = code, checkout_url = url
  where id = target and status = 'creating'
$$;

-- Cartão recusado pode ser tentado de novo na mesma cobrança: ela só acaba depois do prazo, com folga.
create function private.charge_failed(target uuid) returns void
language sql security definer set search_path = '' as $$
  update public.online_charges set status = 'ended' where id = target and status = 'pending' and expires_at < now() - interval '15 minutes'
$$;

create or replace function private.charge_paid(target uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.online_charges;
begin
  select * into c from public.online_charges where id = target;
  if not found then return; end if;
  -- Mesma ordem de travas de quem recebe na mão: primeiro a comanda.
  perform 1 from public.tabs where id = c.tab_id for update;
  update public.online_charges set status = 'paid' where id = target and status <> 'paid';
  if not found then return; end if;
  insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, charge_id)
  values (c.establishment_id, c.tab_id, c.kind, c.amount_cents, c.id, c.id);
  if exists (select 1 from public.tabs where id = c.tab_id and status = 'open') then perform private.close_if_paid(c.tab_id); end if;
end $$;

create or replace function private.customer_tab(hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('billRequested', t.bill_requested_at is not null,
    'subtotal', v.subtotal, 'service', v.service, 'total', v.total, 'paid', v.paid,
    'pix', exists (select 1 from public.payment_accounts a where a.establishment_id = t.establishment_id),
    'charge', (select jsonb_build_object('kind', c.kind, 'code', c.qr_code, 'url', c.checkout_url, 'cents', c.amount_cents) from public.online_charges c
      where c.tab_id = t.id and c.session_id = s.session_id and c.status = 'pending' and c.expires_at > now()
      order by c.created_at desc limit 1))
  from private.session_of(hash) s
  join public.tabs t on t.spot_id = s.spot_id and t.status = 'open'
  cross join lateral private.tab_totals(t.id) v
$$;

-- Mesmas funções, com o novo nome da tabela.
create or replace function public.remove_payment_account(est uuid) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_role(est, 'owner') then return 'forbidden'; end if;
  -- Sem a chave não dá para saber se um Pix já gerado foi pago.
  if exists (select 1 from public.online_charges where establishment_id = est and status in ('creating', 'pending') and expires_at > now()) then
    return 'pix_open';
  end if;
  delete from public.payment_accounts where establishment_id = est;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (est, private.uid(), 'payment_account.removed', '{}'::jsonb);
  return 'ok';
end $$;

create or replace function private.charge_ended(target uuid) returns void
language sql security definer set search_path = '' as $$
  update public.online_charges set status = 'ended' where id = target and status in ('creating', 'pending')
$$;

create or replace function private.claim_charges(est uuid, hash text) returns table (id uuid, establishment_id uuid, order_id text, cents integer)
language sql security definer set search_path = '' as $$
  update public.online_charges c set checked_at = now()
  where c.id in (
    select x.id from public.online_charges x
    where x.establishment_id = coalesce(est, (select s.establishment_id from private.session_of(hash) s)) and x.status = 'pending'
      and (x.checked_at is null or x.checked_at < now() - greatest(interval '6 seconds', (now() - x.created_at) / 50))
    order by x.checked_at nulls first limit 5 for update skip locked)
  returning c.id, c.establishment_id, c.mp_order_id, c.amount_cents
$$;

revoke execute on function private.start_charge(text, integer, text), private.charge_created(uuid, text, text, text),
  private.charge_failed(uuid) from public;
grant execute on function private.start_charge(text, integer, text), private.charge_created(uuid, text, text, text),
  private.charge_failed(uuid) to app_server;
