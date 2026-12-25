-- Fase 1: estabelecimentos, equipe e auditoria.
-- O RLS é a fronteira de segurança. Toda tabela nova precisa de ENABLE + FORCE e de grants explícitos.

-- Nada nasce acessível: cada tabela e função recebe só o que precisa.
-- O EXECUTE para PUBLIC é um padrão global do Postgres: revogar só "in schema" não tem efeito.
alter default privileges revoke execute on functions from public;
revoke create on schema public from public;

-- Papéis. Nenhum é superusuário nem ignora RLS. As senhas são definidas fora da migração.
--   app_user:    o que um usuário logado pode fazer; só é assumido dentro de `withUser`.
--   app_server:  conexão da aplicação; sem assumir app_user não lê nada (NOINHERIT).
--   auth_server: conexão do Better Auth; só enxerga o schema auth.
create role app_user nologin;
create role app_server login noinherit nobypassrls;
create role auth_server login noinherit nobypassrls;
grant app_user to app_server;
grant usage on schema public to app_user, app_server;

create schema private;
revoke all on schema private from public;
grant usage on schema private to app_user, app_server;

-- Quem é o usuário da transação (definido por `withUser`).
create function private.uid() returns uuid language sql stable set search_path = '' as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

-- Contas, senhas e sessões (tabelas do Better Auth). A aplicação não tem acesso a este schema.
create schema auth;
revoke all on schema auth from public;
grant usage on schema auth to auth_server;
alter role auth_server set search_path = auth;

create table auth."user" (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null unique,
  "emailVerified" boolean not null default false,
  image text,
  username text unique,
  "displayUsername" text,
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now()
);
create table auth.session (
  id uuid primary key default gen_random_uuid(),
  "userId" uuid not null references auth."user" (id) on delete cascade,
  token text not null unique,
  "expiresAt" timestamptz not null,
  "ipAddress" text,
  "userAgent" text,
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now()
);
create index session_by_user on auth.session ("userId");
create table auth.account (
  id uuid primary key default gen_random_uuid(),
  "userId" uuid not null references auth."user" (id) on delete cascade,
  "accountId" text not null,
  "providerId" text not null,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" timestamptz,
  "refreshTokenExpiresAt" timestamptz,
  scope text,
  password text,
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now()
);
create index account_by_user on auth.account ("userId");
create table auth.verification (
  id uuid primary key default gen_random_uuid(),
  identifier text not null,
  value text not null,
  "expiresAt" timestamptz not null,
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now()
);
create index verification_identifier on auth.verification (identifier);
grant select, insert, update, delete on all tables in schema auth to auth_server;

create type public.member_role as enum ('owner', 'manager', 'cashier', 'waiter', 'kitchen', 'bar');

create table public.establishments (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  status text not null default 'active' check (status in ('active', 'suspended')),
  auto_approve_enabled boolean not null default true,
  auto_approve_minutes integer not null default 5 check (auto_approve_minutes between 1 and 60),
  created_at timestamptz not null default now()
);

create table public.profiles (
  user_id uuid primary key references auth."user" (id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9._-]{3,30}$')
);

create table public.memberships (
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  user_id uuid not null references auth."user" (id) on delete cascade,
  role public.member_role not null,
  created_at timestamptz not null default now(),
  primary key (establishment_id, user_id)
);
create index memberships_user on public.memberships (user_id);

create table public.platform_admins (
  user_id uuid primary key references auth."user" (id) on delete cascade
);

create table public.audit_log (
  id bigint generated always as identity primary key,
  establishment_id uuid not null references public.establishments (id),
  actor_id uuid,
  action text not null,
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index audit_log_establishment on public.audit_log (establishment_id, created_at desc);

create table private.login_attempts (
  username text not null,
  attempted_at timestamptz not null default now()
);
create index login_attempts_recent on private.login_attempts (username, attempted_at);

revoke all on public.establishments, public.profiles, public.memberships,
  public.platform_admins, public.audit_log from public;

-- Funções auxiliares. SECURITY DEFINER para as políticas não entrarem em recursão.
create function private.role_in(est uuid) returns public.member_role
language sql stable security definer set search_path = '' as $$
  select m.role from public.memberships m
  join public.establishments e on e.id = m.establishment_id
  where m.establishment_id = est and m.user_id = private.uid() and e.status = 'active'
$$;

create function private.is_member(est uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m where m.establishment_id = est and m.user_id = private.uid())
$$;

create function private.is_platform_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.platform_admins p where p.user_id = private.uid())
$$;

-- Redefinir senha ou apagar uma conta afeta todos os lugares onde ela entra. Por isso o dono só
-- mexe em quem não é dono e não tem vínculo com nenhum outro estabelecimento.
create function private.can_manage_account(target uuid, est uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(private.role_in(est) = 'owner', false)
    and exists (select 1 from public.memberships where user_id = target and establishment_id = est and role <> 'owner')
    and not exists (select 1 from public.memberships where user_id = target and establishment_id <> est)
    and not exists (select 1 from public.platform_admins where user_id = target)
$$;

-- RLS
alter table public.establishments enable row level security;
alter table public.establishments force row level security;
alter table public.profiles enable row level security;
alter table public.profiles force row level security;
alter table public.memberships enable row level security;
alter table public.memberships force row level security;
alter table public.platform_admins enable row level security;
alter table public.platform_admins force row level security;
alter table public.audit_log enable row level security;
alter table public.audit_log force row level security;
alter table private.login_attempts enable row level security;
alter table private.login_attempts force row level security;

-- As funções SECURITY DEFINER rodam como o dono das tabelas. Como o RLS é forçado, o dono precisa
-- de uma política explícita; assim nada depende de ele ter BYPASSRLS (no Neon isso varia).
do $$
declare t text;
begin
  foreach t in array array['public.establishments', 'public.profiles', 'public.memberships',
    'public.platform_admins', 'public.audit_log', 'private.login_attempts'] loop
    execute format('create policy owner_functions on %s to %I using (true) with check (true)', t, current_user);
  end loop;
end $$;

grant select on public.establishments to app_user;
grant update (name, auto_approve_enabled, auto_approve_minutes) on public.establishments to app_user;
create policy establishments_select on public.establishments for select to app_user
  using (private.is_member(id) or private.is_platform_admin());
create policy establishments_update on public.establishments for update to app_user
  using (private.role_in(id) = 'owner') with check (private.role_in(id) = 'owner');

-- Não há grant de INSERT: vínculo novo só por `add_staff`. Vínculos de dono são do admin da plataforma,
-- senão um dono rebaixaria o sócio e depois trocaria a senha dele.
grant select, delete on public.memberships to app_user;
grant update (role) on public.memberships to app_user;
create policy memberships_select on public.memberships for select to app_user
  using (user_id = private.uid() or private.role_in(establishment_id) in ('owner', 'manager'));
create policy memberships_update on public.memberships for update to app_user
  using (private.role_in(establishment_id) = 'owner' and role <> 'owner')
  with check (private.role_in(establishment_id) = 'owner' and role <> 'owner');
create policy memberships_delete on public.memberships for delete to app_user
  using (private.role_in(establishment_id) = 'owner' and role <> 'owner');

grant select on public.profiles to app_user;
create policy profiles_select on public.profiles for select to app_user using (
  user_id = private.uid() or private.is_platform_admin() or exists (
    select 1 from public.memberships m
    where m.user_id = profiles.user_id and private.role_in(m.establishment_id) in ('owner', 'manager'))
);

grant select on public.audit_log to app_user;
create policy audit_log_select on public.audit_log for select to app_user
  using (private.role_in(establishment_id) in ('owner', 'manager'));

-- O perfil acompanha a conta criada pelo Better Auth. O cadastro público fica desligado.
create function private.create_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.username is not null then
    insert into public.profiles (user_id, username) values (new.id, new.username);
  end if;
  return new;
end $$;
create trigger create_profile after insert on auth."user"
  for each row execute function private.create_profile();

-- Um estabelecimento nunca fica sem dono. O lock evita que duas remoções simultâneas passem.
create function private.keep_one_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.role = 'owner' and (tg_op = 'DELETE' or new.role <> 'owner') then
    perform 1 from public.establishments where id = old.establishment_id for update;
    if not exists (select 1 from public.memberships
      where establishment_id = old.establishment_id and role = 'owner' and user_id <> old.user_id) then
      raise exception 'O estabelecimento precisa de ao menos um dono' using errcode = '23514';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger keep_one_owner before update or delete on public.memberships
  for each row execute function private.keep_one_owner();

create function private.audit_membership() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.memberships := case when tg_op = 'DELETE' then old else new end;
begin
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (r.establishment_id, private.uid(), 'membership.' || lower(tg_op),
    jsonb_build_object('user_id', r.user_id, 'role', r.role));
  return null;
end $$;
create trigger audit_membership after insert or update or delete on public.memberships
  for each row execute function private.audit_membership();

create function private.audit_establishment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (new.id, private.uid(), 'establishment.' || lower(tg_op), jsonb_build_object(
    'name', new.name, 'status', new.status,
    'auto_approve_enabled', new.auto_approve_enabled, 'auto_approve_minutes', new.auto_approve_minutes));
  return null;
end $$;
create trigger audit_establishment after insert or update on public.establishments
  for each row execute function private.audit_establishment();

-- Ações do admin da plataforma. A permissão é conferida dentro da função.
create function public.create_establishment(name text, owner_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare new_id uuid;
begin
  if not private.is_platform_admin() then
    raise exception 'Sem permissão' using errcode = '42501';
  end if;
  insert into public.establishments (name) values (btrim(create_establishment.name)) returning id into new_id;
  insert into public.memberships (establishment_id, user_id, role) values (new_id, owner_id, 'owner');
  return new_id;
end $$;

create function public.set_establishment_status(id uuid, status text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Sem permissão' using errcode = '42501';
  end if;
  update public.establishments e set status = set_establishment_status.status where e.id = set_establishment_status.id;
end $$;

-- Só entra conta que ainda não trabalha em lugar nenhum: ninguém anexa a conta de outra pessoa.
create function public.add_staff(est uuid, target uuid, new_role public.member_role) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(target::text, 0));
  if not coalesce(private.role_in(est) = 'owner', false) or new_role = 'owner'
    or exists (select 1 from public.memberships where user_id = target)
    or exists (select 1 from public.platform_admins where user_id = target) then
    raise exception 'Sem permissão' using errcode = '42501';
  end if;
  insert into public.memberships (establishment_id, user_id, role) values (est, target, new_role);
end $$;

-- Redefinição de senha acontece no Auth; aqui fica o registro de quem fez.
create function public.log_password_reset(est uuid, target uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.can_manage_account(target, est) then
    raise exception 'Sem permissão' using errcode = '42501';
  end if;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (est, private.uid(), 'account.password_reset', jsonb_build_object('user_id', target));
end $$;

-- Limite de login: tentativas sem sucesso em 15 minutos, por usuário (5) e por IP (30).
create function private.register_login_attempt(name text, max_attempts integer) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(name, 0));
  delete from private.login_attempts where attempted_at < now() - interval '15 minutes';
  if (select count(*) from private.login_attempts where username = name) >= max_attempts then
    return false;
  end if;
  insert into private.login_attempts (username) values (name);
  return true;
end $$;

-- Devolve uma tentativa que não deve contar (login certo, ou Auth fora do ar).
create function private.undo_login_attempt(name text) returns void
language sql security definer set search_path = '' as $$
  delete from private.login_attempts where ctid = (
    select ctid from private.login_attempts where username = name order by attempted_at desc limit 1)
$$;

create function private.clear_login_attempts(name text) returns void
language sql security definer set search_path = '' as $$
  delete from private.login_attempts where username = name
$$;

revoke execute on all functions in schema private from public;
revoke execute on all functions in schema public from public;
grant execute on function private.role_in(uuid), private.is_member(uuid), private.is_platform_admin(),
  private.can_manage_account(uuid, uuid), private.uid() to app_user;
grant execute on function public.create_establishment(text, uuid),
  public.set_establishment_status(uuid, text),
  public.log_password_reset(uuid, uuid),
  public.add_staff(uuid, uuid, public.member_role) to app_user;
grant execute on function private.register_login_attempt(text, integer), private.undo_login_attempt(text),
  private.clear_login_attempts(text) to app_server;
