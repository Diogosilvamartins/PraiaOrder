-- Devolução voluntária. A contabilização continua exclusiva de private.charge_returned.
create table private.order_refunds (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments(id),
  charge_id uuid not null references public.online_charges(id) on delete cascade,
  cents integer not null check (cents > 0),
  previous integer not null check (previous >= 0),
  requester uuid not null, reason text not null, requested_at timestamptz not null default now(),
  decided_by uuid, decision text, decided_at timestamptz,
  state text not null default 'pending' check (state in ('pending','sending','rejected','failed','confirmed','changed')),
  finished_at timestamptz
);
create unique index one_open_refund on private.order_refunds(charge_id) where state in ('pending','sending');
create index refund_history on private.order_refunds(establishment_id,requested_at desc);
alter table private.order_refunds enable row level security;
alter table private.order_refunds force row level security;
revoke all on private.order_refunds from public, app_user, app_server;
do $$ begin
  execute format('create policy owner_functions on private.order_refunds to %I using (true) with check (true)', current_user);
end $$;

-- Tanto o webhook quanto a consulta direta passam por esta mesma escrituração.
create function private.match_order_refund() returns trigger language plpgsql set search_path = '' as $$
begin
  update private.order_refunds r set finished_at = clock_timestamp(),
    state = case when r.state = 'sending' and new.cents = r.cents then 'confirmed' else 'changed' end
    where r.charge_id = new.charge_id and r.establishment_id = new.establishment_id and r.state in ('pending','sending');
  return new;
end $$;
revoke execute on function private.match_order_refund() from public;
create trigger match_order_refund after insert on public.payment_returns
  for each row when (new.source = 'mercado_pago') execute function private.match_order_refund();

create view private.refundable_orders as
select c.id,c.establishment_id,c.kind,c.created_at,c.amount_cents,c.mp_user_id,c.mp_order_id,
  (select coalesce(sum(r.cents),0)::integer from public.payment_returns r where r.charge_id = c.id and r.source='mercado_pago') as previous
from public.online_charges c
join public.payment_accounts a on a.establishment_id=c.establishment_id and a.mp_user_id=c.mp_user_id
where c.status='paid' and c.state in ('approved','partially_refunded') and c.mp_order_id <> ''
  and exists (select 1 from public.payments p where p.charge_id=c.id and p.voided_at is null)
  and not exists (select 1 from public.charge_disputes d where d.charge_id=c.id)
  and not exists (select 1 from public.payment_returns r where r.tab_id=c.tab_id and r.source='manual');
revoke all on private.refundable_orders from public, app_user, app_server;

create function public.refund_panel(est uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.has_role(est,'owner','manager') then return null; end if;
  return jsonb_build_object(
    'charges', coalesce((select jsonb_agg(x) from (
      select c.id,c.kind,c.created_at as at,c.amount_cents as total,c.previous,right(c.mp_order_id,8) as code
      from private.refundable_orders c where c.establishment_id=est and c.previous<c.amount_cents
      and not exists(select 1 from private.order_refunds r where r.charge_id=c.id and r.state in ('pending','sending'))
      order by c.created_at desc limit 100) x),'[]'::jsonb),
    'history', coalesce((select jsonb_agg(x) from (
      select r.id,r.state,r.cents,r.reason,r.requested_at as at,r.decision,r.decided_at as decided,
        r.finished_at as finished, u.username as requester,v.username as reviewer,
        c.kind,right(c.mp_order_id,8) as code,c.amount_cents as total,r.previous,c.created_at as sold
      from private.order_refunds r join public.online_charges c on c.id=r.charge_id
      left join public.profiles u on u.user_id=r.requester left join public.profiles v on v.user_id=r.decided_by
      where r.establishment_id=est order by (r.state in ('pending','sending')) desc,r.requested_at desc
      limit (100 + (select count(*) from private.order_refunds q where q.establishment_id=est and q.state in ('pending','sending')))) x),'[]'::jsonb));
end $$;

create function public.ask_order_refund(est uuid, target uuid, value_cents integer, seen integer, why text) returns text
language plpgsql security definer set search_path = '' as $$
declare c private.refundable_orders%rowtype;
begin
  if not private.has_role(est,'owner','manager') then return 'forbidden'; end if;
  if private.safe_text(why) is null or value_cents is null or value_cents <= 0 then return 'bad'; end if;
  perform 1 from public.online_charges where id=target and establishment_id=est for update;
  if not found then return 'forbidden'; end if;
  select * into c from private.refundable_orders where id=target and establishment_id=est;
  if not found or seen is distinct from c.previous or value_cents > c.amount_cents-c.previous then return 'stale'; end if;
  insert into private.order_refunds(establishment_id,charge_id,cents,previous,requester,reason)
    values(est,target,value_cents,seen,private.uid(),private.safe_text(why)) on conflict do nothing;
  if not found then return 'stale'; end if;
  return 'ok';
end $$;

-- Apenas a transição atômica pending -> sending autoriza um POST. Conferir nunca autoriza envio.
create function public.review_order_refund(est uuid, target uuid, choice text, why text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r private.order_refunds; c private.refundable_orders%rowtype;
begin
  if not private.has_role(est,'owner') then return '{"result":"forbidden"}'; end if;
  if choice is null or choice not in ('approve','reject','check') or (choice <> 'check' and private.safe_text(why) is null)
    then return '{"result":"bad"}'; end if;
  perform 1 from public.online_charges x join private.order_refunds q on q.charge_id=x.id
    where q.id=target and q.establishment_id=est and x.establishment_id=est for update of x;
  select * into r from private.order_refunds where establishment_id=est and id=target for update;
  if not found or r.state <> (case when choice='check' then 'sending' else 'pending' end) then return '{"result":"stale"}'; end if;
  if choice='reject' then
    update private.order_refunds set decided_by=private.uid(),decision=private.safe_text(why),decided_at=now(),
      state='rejected',finished_at=now() where id=target;
    return '{"result":"ok"}';
  end if;
  select * into c from private.refundable_orders where id=r.charge_id and establishment_id=est;
  if not found or c.previous<>r.previous or r.cents>c.amount_cents-c.previous then return '{"result":"stale"}'; end if;
  if choice='approve' then
    update private.order_refunds set decided_by=private.uid(),decision=private.safe_text(why),decided_at=now(),state='sending' where id=target;
  end if;
  return jsonb_build_object('result',choice,'id',c.id,'orderId',c.mp_order_id,'account',c.mp_user_id,
    'kind',c.kind,'cents',c.amount_cents,'previous',r.previous,'amount',r.cents);
end $$;

-- Somente o servidor pode encerrar uma tentativa comprovadamente não enviada ou recusada.
create function private.refund_not_sent(target uuid) returns void language sql security definer set search_path = '' as $$
  update private.order_refunds set state='failed',finished_at=now() where id=target and state='sending'
$$;
revoke execute on function private.refund_not_sent(uuid) from public;
grant execute on function private.refund_not_sent(uuid) to app_server;
revoke execute on function public.refund_panel(uuid), public.ask_order_refund(uuid,uuid,integer,integer,text),
  public.review_order_refund(uuid,uuid,text,text) from public;
grant execute on function public.refund_panel(uuid), public.ask_order_refund(uuid,uuid,integer,integer,text),
  public.review_order_refund(uuid,uuid,text,text) to app_user;
