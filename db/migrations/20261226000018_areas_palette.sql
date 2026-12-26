-- Áreas do menu que o dono esconde de cada função, e a cor única das telas da equipe.
-- A versão anterior do app continua funcionando depois desta migração.
alter table public.establishments
  add column palette text not null default 'cinza' check (palette in ('cinza', 'verde', 'ambar')),
  add column hidden_areas jsonb not null default '{}' check (jsonb_typeof(hidden_areas) = 'object');
grant update (palette, hidden_areas) on public.establishments to app_user;

-- O gerente passa a mudar também a cor. As áreas escondidas continuam só do dono.
create or replace function private.limit_manager_settings() returns trigger
language plpgsql set search_path = '' as $$
declare allowed text[] := array['auto_approve_enabled', 'auto_approve_minutes', 'service_percent', 'accepting_orders',
  'prep_minutes', 'hours_enabled', 'calls_to_waiter', 'delivery_enabled', 'delivery_fee_cents', 'delivery_radius_m', 'lat', 'lng', 'palette'];
begin
  if current_user = 'app_user' and private.role_in(old.id) is distinct from 'owner'
    and (to_jsonb(new) - allowed) is distinct from (to_jsonb(old) - allowed) then
    raise insufficient_privilege using message = 'only the owner changes this';
  end if;
  return new;
end $$;
