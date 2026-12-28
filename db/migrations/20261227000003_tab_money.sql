-- Cálculo único dos valores da comanda e chave de proteção, desligada (RF-01, RF-07, RF-41).
-- Só acrescenta: nenhuma função atual usa os dois, e o app anterior segue funcionando.

-- Sem linha, o estabelecimento está com a proteção desligada. Não há função que grave aqui.
create table public.payment_protection (
  establishment_id uuid primary key references public.establishments (id),
  level text not null check (level in ('online', 'completa')),
  changed_at timestamptz not null default now()
);

alter table public.payment_protection enable row level security;
alter table public.payment_protection force row level security;
revoke all on public.payment_protection from public;
do $$ begin
  execute format('create policy owner_functions on public.payment_protection to %I using (true) with check (true)', current_user);
end $$;

-- Ligada em qualquer nível. Quem chama lê depois de travar a comanda.
create function private.protected(est uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.payment_protection where establishment_id = est)
$$;

-- Parte de `private.tab_totals`. Os campos que valem 0 ainda não têm de onde vir.
-- `reserved`: toda cobrança não resolvida (`creating` ou `pending`), de qualquer sessão e idade.
create function private.tab_money(target uuid)
returns table (total integer, paid integer, refunded integer, reserved integer, available integer,
  refund_due integer, pending integer, loss integer, courtesy integer, excess integer)
language sql stable security definer set search_path = '' as $$
  select v.total, v.paid, z.refunded, r.reserved, greatest(0, v.total - (v.paid - z.refunded) - r.reserved),
    0, 0, 0, 0, greatest(0, v.paid - z.refunded - v.total)
  from public.tabs t
  cross join lateral private.tab_totals(t.id) v
  cross join (select 0 as refunded) z
  cross join lateral (select coalesce(sum(x.amount_cents), 0)::integer as reserved
    from public.online_charges x
    where x.tab_id = t.id and x.establishment_id = t.establishment_id and x.status in ('creating', 'pending')) r
  where t.id = target
$$;

-- Só as funções do banco chamam: nenhum papel da aplicação recebe `execute`.
revoke execute on function private.protected(uuid), private.tab_money(uuid) from public;
