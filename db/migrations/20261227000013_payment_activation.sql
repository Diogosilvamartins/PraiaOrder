-- Ativação do nível `online` (RF-41, RF-38, RF-24, RNF-05, RNF-13 e RNF-14 da SPEC pagamentos-duplicados-mercado-pago).
-- Só funções novas: nenhum estabelecimento muda de nível aqui, e o app anterior segue funcionando.
-- Sem linha em `payment_protection`, o nível é `desligada`.

-- A Plataforma pergunta por execução recente uma vez por estabelecimento: sem isto, varreria o histórico inteiro.
create index reconcile_runs_ok on private.reconcile_runs (finished_at) where result = 'ok';

-- O que falta, entre o que o banco consegue conferir, para o estabelecimento chegar a `target`. Descer não tem condição.
create function private.payment_missing(est uuid, target text) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare
  current_level text := coalesce((select p.level from public.payment_protection p where p.establishment_id = est), 'desligada');
  missing text[] := '{}';
begin
  if target = 'online' and current_level = 'desligada' then
    -- A falha do agendador é calculada na leitura, sem depender dele (RF-38).
    if not exists (select 1 from private.reconcile_runs r where r.result = 'ok' and r.finished_at > now() - interval '45 minutes') then
      missing := missing || 'scheduler'::text;
    end if;
    if exists (select 1 from public.online_charges c where c.establishment_id = est
        and c.status in ('creating', 'pending') and c.intent_id is null) then
      missing := missing || 'legacy'::text;
    end if;
  elsif target = 'completa' and current_level <> 'completa' then
    if current_level = 'desligada' then missing := missing || 'one_step'::text; end if;
    -- O nível `completa` ainda não está disponível.
    missing := missing || 'full_unavailable'::text;
  end if;
  return missing;
end $$;

-- Nível atual e próximo, o que falta para subir e a última execução do agendador. Sem `est`, só o agendador.
-- Só contagens e horários: a Plataforma não vê valor, nome, mesa ou WhatsApp.
create function public.payment_level_status(est uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  current_level text;
  next_level text;
begin
  if not private.is_platform_admin() then raise insufficient_privilege; end if;
  if exists (select 1 from public.establishments e where e.id = est) then
    current_level := coalesce((select p.level from public.payment_protection p where p.establishment_id = est), 'desligada');
    next_level := case current_level when 'desligada' then 'online' when 'online' then 'completa' end;
  end if;
  return jsonb_build_object(
    'level', current_level,
    'next', next_level,
    'missing', to_jsonb(coalesce(private.payment_missing(est, next_level), '{}')),
    'unadopted', (select count(*) from public.online_charges c where c.establishment_id = est
      and c.status in ('creating', 'pending') and c.intent_id is null),
    'schedulerOk', exists (select 1 from private.reconcile_runs r
      where r.result = 'ok' and r.finished_at > now() - interval '45 minutes'),
    'lastRun', (select jsonb_build_object('startedAt', r.started_at, 'finishedAt', r.finished_at, 'result', r.result)
      from private.reconcile_runs r order by r.id desc limit 1));
end $$;

-- Sobe um nível por vez e desce sempre. Devolve o que falta; lista vazia é mudança feita (ou nível já atual).
-- `confirmations`: o que o banco não consegue conferir, `published` (versão publicada) e `inventory` (inventário revisto).
-- A trava do estabelecimento ordena duas mudanças, sem segurar cobranças em andamento: cada cobrança lê o nível
-- depois de travar a comanda, e a anterior à mudança segue contando na reserva.
create function public.set_payment_level(est uuid, new_level text, confirmations jsonb default '[]') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  current_level text;
  missing text[];
  confirmed jsonb := '[]';
begin
  if not private.is_platform_admin() then raise insufficient_privilege; end if;
  if new_level is null or new_level not in ('desligada', 'online', 'completa') then return '["bad"]'; end if;
  perform 1 from public.establishments e where e.id = est for no key update;
  if not found then return '["bad"]'; end if;
  current_level := coalesce((select p.level from public.payment_protection p where p.establishment_id = est), 'desligada');
  if new_level = current_level then return '[]'; end if;

  missing := private.payment_missing(est, new_level);
  if current_level = 'desligada' and new_level = 'online' then
    if coalesce(confirmations ? 'published', false) then confirmed := confirmed || '["published"]';
    else missing := missing || 'confirm_published'::text; end if;
    if coalesce(confirmations ? 'inventory', false) then confirmed := confirmed || '["inventory"]';
    else missing := missing || 'confirm_inventory'::text; end if;
  end if;
  if cardinality(missing) > 0 then return to_jsonb(missing); end if;

  if new_level = 'desligada' then
    delete from public.payment_protection p where p.establishment_id = est;
  else
    insert into public.payment_protection (establishment_id, level) values (est, new_level)
    on conflict (establishment_id) do update set level = excluded.level, changed_at = now();
  end if;
  insert into public.audit_log (establishment_id, actor_id, action, details)
  values (est, private.uid(), 'payment.level_changed',
    jsonb_build_object('from', current_level, 'to', new_level, 'confirmations', confirmed));
  return '[]';
end $$;

revoke execute on function private.payment_missing(uuid, text), public.payment_level_status(uuid),
  public.set_payment_level(uuid, text, jsonb) from public;
grant execute on function public.payment_level_status(uuid), public.set_payment_level(uuid, text, jsonb) to app_user;
