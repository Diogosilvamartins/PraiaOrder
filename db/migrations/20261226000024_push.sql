-- Aviso no celular bloqueado (Web Push): aparelhos inscritos e a chave que assina os envios.
create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  user_id uuid not null,
  endpoint text not null check (char_length(endpoint) between 20 and 600),
  p256dh text not null check (char_length(p256dh) <= 200),
  auth text not null check (char_length(auth) <= 100),
  -- Novidades que já viraram aviso neste aparelho.
  sent text[] not null default '{}',
  created_at timestamptz not null default now(),
  unique (establishment_id, endpoint)
);
create table private.push_keys (
  id boolean primary key default true check (id),
  public_key text not null,
  -- Chave privada cifrada pelo aplicativo; o banco não sabe abrir.
  sealed_private text not null
);
do $$
declare t text;
begin
  foreach t in array array['public.push_subscriptions', 'private.push_keys'] loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
    execute format('revoke all on %s from public', t);
    execute format('create policy owner_functions on %s to %I using (true) with check (true)', t, current_user);
  end loop;
end $$;

create function public.save_push_subscription(est uuid, endpoint text, p256dh text, auth text, known text[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.role_in(est) is null then raise exception 'Sem permissão' using errcode = '42501'; end if;
  -- O aparelho passa a ser de quem está logado nele agora.
  delete from public.push_subscriptions s where s.endpoint = save_push_subscription.endpoint;
  insert into public.push_subscriptions (establishment_id, user_id, endpoint, p256dh, auth, sent)
  values (est, private.uid(), save_push_subscription.endpoint, save_push_subscription.p256dh, save_push_subscription.auth, known);
end $$;

-- Sem `endpoint`, desliga todos os aparelhos de quem chamou (saída da conta).
create function public.remove_push_subscriptions(endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions s
  where s.user_id = private.uid() and (remove_push_subscriptions.endpoint is null or s.endpoint = remove_push_subscriptions.endpoint)
$$;

-- Aparelhos do estabelecimento; `hash` acha o estabelecimento pela sessão do cliente ou pela senha da fila.
create function private.push_targets(est uuid, hash text)
returns table (id uuid, establishment_id uuid, user_id uuid, endpoint text, p256dh text, auth text)
language sql stable security definer set search_path = '' as $$
  select s.id, s.establishment_id, s.user_id, s.endpoint, s.p256dh, s.auth from public.push_subscriptions s
  where s.establishment_id = coalesce(est,
    (select c.establishment_id from public.customer_sessions c where c.token_hash = hash),
    (select w.establishment_id from public.waitlist_entries w where w.token_hash = hash))
  limit 100
$$;

-- Devolve só o que este aparelho ainda não recebeu. A trava evita dois avisos iguais ao mesmo tempo.
create function private.push_claim(target uuid, keys text[]) returns text[]
language plpgsql security definer set search_path = '' as $$
declare before text[];
begin
  select s.sent into before from public.push_subscriptions s where s.id = target for update;
  if not found then return '{}'; end if;
  update public.push_subscriptions s set sent = keys where s.id = target and s.sent is distinct from keys;
  return array(select k from unnest(keys) k where not (k = any (before)));
end $$;

create function private.push_drop(target uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions s where s.id = target
$$;

create function private.push_key() returns table (public_key text, sealed_private text)
language sql stable security definer set search_path = '' as $$
  select k.public_key, k.sealed_private from private.push_keys k
$$;

-- A primeira chave gravada vale para sempre.
create function private.init_push_key(public_key text, sealed_private text) returns void
language sql security definer set search_path = '' as $$
  insert into private.push_keys (public_key, sealed_private) values (public_key, sealed_private) on conflict do nothing
$$;

revoke all on function public.save_push_subscription(uuid, text, text, text, text[]), public.remove_push_subscriptions(text),
  private.push_targets(uuid, text), private.push_claim(uuid, text[]), private.push_drop(uuid), private.push_key(),
  private.init_push_key(text, text) from public;
grant execute on function public.save_push_subscription(uuid, text, text, text, text[]), public.remove_push_subscriptions(text) to app_user;
grant execute on function private.push_targets(uuid, text), private.push_claim(uuid, text[]), private.push_drop(uuid),
  private.push_key(), private.init_push_key(text, text) to app_server;
