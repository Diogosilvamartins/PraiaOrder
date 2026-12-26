-- LGPD: nome, WhatsApp e endereço do cliente só ficam 90 dias. O pedido e os valores continuam nos relatórios.
create table private.maintenance (
  job text primary key,
  ran_on date not null
);
alter table private.maintenance enable row level security;
alter table private.maintenance force row level security;
revoke all on private.maintenance from public;
do $$ begin
  execute format('create policy owner_functions on private.maintenance to %I using (true) with check (true)', current_user);
end $$;

create function private.purge_personal_data() returns void
language plpgsql security definer set search_path = '' as $$
declare cutoff timestamptz := now() - interval '90 days';
begin
  -- Uma vez por dia: a primeira chamada do dia apaga, as outras saem aqui.
  insert into private.maintenance as m (job, ran_on) values ('purge_personal_data', current_date)
    on conflict (job) do update set ran_on = current_date where m.ran_on < current_date;
  if not found then return; end if;
  update public.customer_sessions set customer_name = null, customer_whatsapp = null
    where created_at < cutoff and (customer_name is not null or customer_whatsapp is not null);
  update public.waitlist_entries set name = 'Removido', whatsapp = null
    where created_at < cutoff and (name <> 'Removido' or whatsapp is not null);
  update public.deliveries set address = '', reference = '', lat = null, lng = null
    where created_at < cutoff and status in ('done', 'cancelled') and (address <> '' or reference <> '' or lat is not null);
end $$;

revoke all on function private.purge_personal_data() from public;
grant execute on function private.purge_personal_data() to app_server;
