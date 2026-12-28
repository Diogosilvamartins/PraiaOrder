-- Código de vínculo entre aparelhos (RF-46 da SPEC pagamentos-duplicados-mercado-pago).
-- Só acrescenta tabelas e funções e amplia a leitura da mesa: o app anterior segue funcionando.

-- O identificador é público; da parte secreta, só o hash chega ao banco.
create table private.intent_codes (
  id text primary key check (char_length(id) between 8 and 40),
  intent_id uuid not null,
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  tab_id uuid not null,
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  -- O 5º erro invalida o código.
  errors integer not null default 0 check (errors between 0 and 5),
  invalidated_at timestamptz,
  used_at timestamptz,
  used_by uuid references public.customer_sessions (id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  foreign key (intent_id, establishment_id, tab_id) references public.payment_intents (id, establishment_id, tab_id) on delete cascade
);
create index intent_codes_intent on private.intent_codes (intent_id, created_at);
-- 1 código em vigor por parcela.
create unique index intent_codes_live on private.intent_codes (intent_id) where used_at is null and invalidated_at is null;

-- As apresentações. `intent_id` só é preenchido na incorreta, que é a que conta na parcela.
create table private.intent_code_tries (
  id bigint generated always as identity primary key,
  session_id uuid not null references public.customer_sessions (id) on delete cascade,
  intent_id uuid references public.payment_intents (id) on delete cascade,
  tried_at timestamptz not null default now()
);
create index intent_code_tries_session on private.intent_code_tries (session_id, tried_at);
create index intent_code_tries_intent on private.intent_code_tries (intent_id, tried_at) where intent_id is not null;

do $$
declare t text;
begin
  foreach t in array array['intent_codes', 'intent_code_tries'] loop
    execute format('alter table private.%I enable row level security', t);
    execute format('alter table private.%I force row level security', t);
    execute format('revoke all on private.%I from public', t);
    execute format('create policy owner_functions on private.%I to %I using (true) with check (true)', t, current_user);
  end loop;
end $$;

-- Os limites que se ajustam num lugar só. Os 5 erros por código são fixos.
create function private.link_limits(out session_tries integer, out intent_errors integer, out period interval)
language sql immutable set search_path = '' as $$
  select 10, 15, interval '10 minutes'
$$;

create function private.intent_errors(target uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select count(*) from private.intent_code_tries t cross join private.link_limits() l
  where t.intent_id = target and t.tried_at > now() - l.period
$$;

-- A parcela que esta sessão pode continuar em outro aparelho: criada por ela e com cobrança sem resultado.
create function private.linkable_intent(target uuid, person uuid) returns public.payment_intents
language sql stable security definer set search_path = '' as $$
  select i.* from public.payment_intents i
  where i.tab_id = target and i.session_id = person and private.protected(i.establishment_id)
    and exists (select 1 from public.online_charges c where c.intent_id = i.id and c.status in ('creating', 'pending'))
  order by i.created_at desc, i.id limit 1
$$;

-- Para a tela de quem gera: o que aconteceu com o último código. Nulo quando não há o que continuar.
create function private.link_status(target uuid, person uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare parcel public.payment_intents := private.linkable_intent(target, person); c private.intent_codes;
begin
  if parcel.id is null then return null; end if;
  select * into c from private.intent_codes x where x.intent_id = parcel.id order by x.created_at desc, x.id limit 1;
  return jsonb_build_object('id', c.id, 'state', case
    when private.intent_errors(parcel.id) >= (select l.intent_errors from private.link_limits() l) then 'limit'
    when c.id is null then 'none'
    when c.used_at is not null then 'used'
    when c.errors >= 5 then 'errors'
    when c.invalidated_at is not null or c.expires_at <= now() then 'expired'
    else 'active' end);
end $$;

-- Travas, nas 2 funções: comanda, sessão, parcela e código. A da sessão é consultiva, porque o pedido de conta
-- grava a sessão antes da comanda, e uma trava de linha daria impasse.
create function private.new_intent_code(hash text, code_id text, secret_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s record; t public.tabs; parcel public.payment_intents; until timestamptz;
begin
  select * into s from private.session_of(hash);
  if not found then return jsonb_build_object('result', 'session'); end if;
  select * into t from public.tabs x where x.spot_id = s.spot_id and x.status = 'open' for update;
  perform pg_advisory_xact_lock(hashtextextended(s.session_id::text, 0));
  parcel := private.linkable_intent(t.id, s.session_id);
  if parcel.id is null then return jsonb_build_object('result', 'invalid'); end if;
  perform 1 from public.payment_intents i where i.id = parcel.id for update;
  if private.intent_errors(parcel.id) >= (select l.intent_errors from private.link_limits() l) then
    return jsonb_build_object('result', 'too_many');
  end if;
  update private.intent_codes x set invalidated_at = now()
    where x.intent_id = parcel.id and x.used_at is null and x.invalidated_at is null;
  insert into private.intent_codes (id, intent_id, establishment_id, tab_id, secret_hash, expires_at)
  values (code_id, parcel.id, parcel.establishment_id, parcel.tab_id, new_intent_code.secret_hash,
    clock_timestamp() + interval '10 minutes')
  returning expires_at into until;
  return jsonb_build_object('result', 'ok', 'until', to_char(until at time zone 'America/Bahia', 'HH24:MI'));
end $$;

-- Recusa é resultado, não exceção: a contagem da tentativa precisa ficar gravada.
create function private.use_intent_code(hash text, code_id text, secret_hash text) returns text
language plpgsql security definer set search_path = '' as $$
declare s record; t public.tabs; c private.intent_codes; parcel uuid; live boolean; matched boolean; missed boolean;
begin
  select * into s from private.session_of(hash);
  if not found then return 'session'; end if;
  select * into t from public.tabs x where x.spot_id = s.spot_id and x.status = 'open' for update;
  perform pg_advisory_xact_lock(hashtextextended(s.session_id::text, 0));
  -- A recusa pelo limite não conta: senão insistir adiaria a liberação para sempre.
  if (select count(*) from private.intent_code_tries x cross join private.link_limits() l
      where x.session_id = s.session_id and x.tried_at > now() - l.period) >= (select l.session_tries from private.link_limits() l) then
    return 'too_many';
  end if;
  -- Só o código desta comanda chega a ser travado.
  select x.intent_id into parcel from private.intent_codes x where x.id = code_id and x.tab_id = t.id;
  if found then
    perform 1 from public.payment_intents i where i.id = parcel for update;
    select * into c from private.intent_codes x where x.id = code_id for update;
  end if;
  live := c.id is not null and c.used_at is null and c.invalidated_at is null and c.expires_at > clock_timestamp()
    and private.protected(c.establishment_id);
  matched := live and c.secret_hash = use_intent_code.secret_hash;
  missed := live and not matched;
  insert into private.intent_code_tries (session_id, intent_id) values (s.session_id, case when missed then c.intent_id end);
  if missed then
    update private.intent_codes x set errors = x.errors + 1,
      invalidated_at = case when x.errors + 1 >= 5
        or private.intent_errors(c.intent_id) >= (select l.intent_errors from private.link_limits() l) then now() end
      where x.id = c.id;
  end if;
  if not coalesce(matched, false) then return 'invalid'; end if;
  -- Bloco interno: se o vínculo falhar, o código volta a valer e a contagem acima fica.
  begin
    update private.intent_codes x set used_at = now(), used_by = s.session_id where x.id = c.id;
    insert into public.payment_intent_sessions (intent_id, session_id, establishment_id, tab_id)
    values (c.intent_id, s.session_id, c.establishment_id, c.tab_id) on conflict do nothing;
  exception when others then
    return 'invalid';
  end;
  return 'ok';
end $$;

-- Igual à anterior, mais `link` e o Pix ou cartão em aberto da parcela vinculada. A conta, os itens e a parte
-- continuam sendo os da própria sessão. No delivery não há vínculo.
create or replace function private.customer_tab(hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('billRequested', t.bill_requested_at is not null,
    'subtotal', v.subtotal, 'service', v.service, 'total', v.total, 'paid', v.paid,
    'pix', exists (select 1 from public.payment_accounts a where a.establishment_id = t.establishment_id),
    'selfPay', (select e.customer_pays from public.establishments e where e.id = t.establishment_id),
    'publicKey', (select a.public_key from public.payment_accounts a where a.establishment_id = t.establishment_id),
    'wantsCard', (select c.wants_card from public.customer_sessions c where c.id = s.session_id),
    'people', (select count(*) from private.tab_people(t.id) p where p.cents > 0),
    'cashFor', (select c.cash_for_cents from public.customer_sessions c where c.id = s.session_id),
    'mine', (select jsonb_build_object('subtotal', p.cents, 'service', p.service, 'paid', p.paid, 'due', p.due) from private.tab_people(t.id) p where p.session_id = s.session_id),
    'items', coalesce((select jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity, 'cents', x.cents, 'whole', i.unit_price_cents * i.quantity)
        order by o.number, i.product_name, i.id)
      from private.tab_shares(t.id) x join public.order_items i on i.id = x.item_id join public.orders o on o.id = i.order_id where x.session_id = s.session_id), '[]'::jsonb),
    'link', private.link_status(t.id, s.session_id),
    'charge', (select jsonb_build_object('kind', c.kind, 'code', c.qr_code, 'url', c.checkout_url, 'cents', c.amount_cents)
      from private.own_charges(t.id, s.session_id) c
      where (c.session_id = s.session_id or private.protected(t.establishment_id)) and c.status = 'pending' and c.expires_at > now()
      order by c.created_at desc limit 1))
    || private.payment_view(t.id, s.session_id)
  from private.session_of(hash) s
  join public.tabs t on t.spot_id = s.spot_id and t.status = 'open'
  cross join lateral private.tab_totals(t.id) v
$$;

revoke execute on function private.link_limits(), private.intent_errors(uuid), private.linkable_intent(uuid, uuid),
  private.link_status(uuid, uuid), private.new_intent_code(text, text, text), private.use_intent_code(text, text, text) from public;
grant execute on function private.new_intent_code(text, text, text), private.use_intent_code(text, text, text) to app_server;
