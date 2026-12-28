-- Mantém a assinatura antiga para o app anterior. Só o servidor pode informar
-- o estabelecimento já autorizado. Para o cliente, claim_charges valida a sessão.
create function private.claim_charges_with_kind(est uuid, hash text)
returns table (id uuid, establishment_id uuid, order_id text, cents integer, kind text)
language plpgsql security definer set search_path = '' as $$
begin
  if (est is null) = (hash is null) then
    raise exception 'Informe o estabelecimento ou a sessão' using errcode = '42501';
  end if;
  return query
    select q.id, q.establishment_id, q.order_id, q.cents, c.kind::text
    from private.claim_charges(est, hash) as q
    join public.online_charges as c on c.id = q.id and c.establishment_id = q.establishment_id
    where est is null or q.establishment_id = est;
end;
$$;
revoke execute on function private.claim_charges_with_kind(uuid, text) from public, app_user;
grant execute on function private.claim_charges_with_kind(uuid, text) to app_server;
