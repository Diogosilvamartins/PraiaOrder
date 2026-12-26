-- O gerente muda Operação e Delivery. Nome, fiscal, Pix e Mercado Pago continuam só do dono.
drop policy establishments_update on public.establishments;
create policy establishments_update on public.establishments for update to app_user
  using (private.role_in(id) in ('owner', 'manager')) with check (private.role_in(id) in ('owner', 'manager'));

-- A política vale para a linha inteira; o gatilho limita as colunas de quem não é dono.
-- Lista do que pode: coluna nova nasce fechada para o gerente. Sem SECURITY DEFINER de propósito,
-- para current_user ser app_user só quando a mudança vem direto do aplicativo.
create function private.limit_manager_settings() returns trigger
language plpgsql set search_path = '' as $$
declare allowed text[] := array['auto_approve_enabled', 'auto_approve_minutes', 'service_percent', 'accepting_orders',
  'prep_minutes', 'hours_enabled', 'calls_to_waiter', 'delivery_enabled', 'delivery_fee_cents', 'delivery_radius_m', 'lat', 'lng'];
begin
  if current_user = 'app_user' and private.role_in(old.id) is distinct from 'owner'
    and (to_jsonb(new) - allowed) is distinct from (to_jsonb(old) - allowed) then
    raise insufficient_privilege using message = 'only the owner changes this';
  end if;
  return new;
end $$;
revoke execute on function private.limit_manager_settings() from public;
create trigger limit_manager_settings before update on public.establishments
  for each row execute function private.limit_manager_settings();

drop policy opening_hours_insert on public.opening_hours;
create policy opening_hours_insert on public.opening_hours for insert to app_user
  with check (private.role_in(establishment_id) in ('owner', 'manager'));
drop policy opening_hours_delete on public.opening_hours;
create policy opening_hours_delete on public.opening_hours for delete to app_user
  using (private.role_in(establishment_id) in ('owner', 'manager'));
