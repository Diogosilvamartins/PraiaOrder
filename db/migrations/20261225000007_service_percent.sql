-- O dono define a própria taxa de serviço: a porcentagem passa a aceitar de 0 a 100.
alter table public.establishments
  drop constraint establishments_service_percent_check,
  add constraint establishments_service_percent_check check (service_percent between 0 and 100);
