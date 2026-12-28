-- Leitura da tela Pagamentos (RF-24, RF-33, RF-43, RF-44 e UI-09): pendências, baixadas e excedentes com histórico
-- e com o que dá para reverter. Só acrescenta 1 função de leitura. Voltar o app: ninguém a chama.

-- Para quem não é dono nem gerente, devolve nulo. `undo` traz o registro que `revert_action` desfaz e o valor que
-- volta, achados do mesmo jeito que ela acha.
create function public.money_records(est uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when private.has_role(est, 'owner', 'manager') then jsonb_build_object(
    'debts', coalesce((select jsonb_agg(x.item order by x.at, x.id) from (
      select d.created_at as at, d.id, jsonb_build_object('id', d.id, 'spot', t.spot_name,
          'minutes', floor(extract(epoch from now() - d.created_at) / 60)::integer,
          'pending', m.pending, 'loss', m.loss, 'courtesy', m.courtesy, 'received', m.paid - m.refunded,
          'charges', (select count(*) from public.online_charges c where c.tab_id = t.id and c.status in ('creating', 'pending')),
          'history', h.history, 'undo', u.undo) as item,
        m.pending + m.loss + m.courtesy as owed,
        row_number() over (partition by m.pending + m.loss + m.courtesy = 0 order by d.created_at desc) as recent,
        u.undo
      from public.tab_debts d
      join public.tabs t on t.id = d.tab_id
      cross join lateral private.tab_money(t.id) m
      cross join lateral (select jsonb_agg(jsonb_build_object('kind', v.kind, 
            -- O valor do lançamento: a recuperação só mexe no baixado; a anulação dela, nos dois.
            'cents', greatest(abs(v.cents), abs(v.cents + v.written_off_cents)),
            'classification', v.classification, 'reason', v.reason,
            'evidence', case when v.reason is not null then coalesce(v.evidence, 'sem evidência') end,
            'by', (select f.username from public.profiles f where f.user_id = v.actor_id),
            'at', to_char(v.created_at at time zone 'America/Bahia', 'DD/MM HH24:MI')) order by v.id) as history
        from public.tab_debt_moves v where v.debt_id = d.id) h
      cross join lateral (select coalesce(jsonb_agg(z.item order by z.at desc), '[]'::jsonb) as undo from (
          -- Baixa: o que ainda resta dela, porque a recuperação consome primeiro a mais antiga.
          select a.created_at as at, jsonb_build_object('id', a.id, 'kind', 'write_off', 'cents', k.cents,
              'classification', w.classification, 'backToLoss', 0) as item
          from public.money_actions a
          cross join lateral (select v.* from public.tab_debt_moves v
            where v.tab_id = a.tab_id and v.kind = 'written_off' and v.created_at <= a.created_at
            order by v.id desc limit 1) w
          cross join lateral (select greatest(0, least(w.written_off_cents, coalesce(sum(v.written_off_cents), 0)
              - (select coalesce(sum(y.written_off_cents), 0) from public.tab_debt_moves y
                where y.tab_id = a.tab_id and y.kind = 'written_off' and y.classification = w.classification and y.id > w.id
                  and not exists (select 1 from public.tab_debt_moves r where r.reverts_move = y.id))))::integer as cents
            from public.tab_debt_moves v where v.tab_id = a.tab_id and v.classification = w.classification) k
          where a.tab_id = d.tab_id and a.action = 'debt.write_off' and k.cents > 0
            and not exists (select 1 from public.money_actions r where r.reverts = a.id)
          union all
          -- Recebimento: anula o pagamento; o que tinha recuperado volta a ser prejuízo, se a baixa ainda vale.
          select a.created_at, jsonb_build_object('id', a.id, 'kind', 'receive', 'cents', p.amount_cents,
              'classification', null, 'backToLoss', greatest(0, least(
                (select coalesce(-sum(v.written_off_cents), 0)::integer from public.tab_debt_moves v
                  where v.payment_id = p.id and v.classification = 'prejuizo'),
                private.written_off(a.tab_id, 'prejuizo')
                - (select coalesce(sum(v.written_off_cents), 0)::integer from public.tab_debt_moves v
                  where v.tab_id = a.tab_id and v.classification = 'prejuizo'))))
          from public.money_actions a
          join public.payments p on p.id = (select v.payment_id from public.tab_debt_moves v
            where v.tab_id = a.tab_id and v.kind in ('payment', 'recovery') and v.created_at <= a.created_at
            order by v.id desc limit 1)
          where a.tab_id = d.tab_id and a.action = 'debt.receive' and p.voided_at is null
            and not private.payment_settled(p.id)
            and not exists (select 1 from public.money_actions r where r.reverts = a.id)) z) u
      where d.establishment_id = est) x
      -- Sem nada a dever, só aparece enquanto houver o que reverter, e só as mais recentes.
      where x.owed > 0 or (x.undo <> '[]'::jsonb and x.recent <= 50)), '[]'::jsonb),
    'excess', coalesce((select jsonb_agg(x.item order by x.at, x.id) from (
      select e.created_at as at, e.id, e.status, u.undo,
        row_number() over (partition by e.status = 'open' order by e.created_at desc) as recent,
        jsonb_build_object('id', e.id, 'spot', t.spot_name, 'cents', e.cents, 'origin', e.origin,
          'minutes', floor(extract(epoch from now() - e.created_at) / 60)::integer,
          -- Devolver um valor em contestação pode custar 2 vezes.
          'disputed', exists (select 1 from public.charge_disputes g where g.tab_id = t.id),
          -- O gerente só registra a devolução no dia do recebimento e com o caixa dele aberto (K2).
          'ownerOnly', not coalesce(private.is_today(p.created_at) and exists (select 1 from public.cash_sessions k
            where k.id = p.cash_session_id and k.closed_at is null), false),
          'returned', h.returned, 'destined', h.destined, 'history', h.history, 'undo', u.undo) as item
      from public.tab_excess e
      join public.tabs t on t.id = e.tab_id
      left join lateral private.excess_payment(e.id) p on true
      cross join lateral (select
          coalesce(-sum(v.cents) filter (where v.kind in ('returned', 'returned_reverted')), 0)::integer as returned,
          coalesce(-sum(v.cents) filter (where v.kind in ('destined', 'destined_reverted')), 0)::integer as destined,
          jsonb_agg(jsonb_build_object('kind', v.kind, 'cents', abs(v.cents), 'destination', v.destination,
            'consent', v.consent, 'date', to_char(v.happened_on, 'DD/MM/YYYY'), 'reason', v.reason, 'evidence', v.evidence,
            'by', (select f.username from public.profiles f where f.user_id = v.actor_id),
            'at', to_char(v.created_at at time zone 'America/Bahia', 'DD/MM HH24:MI')) order by v.id) as history
        from public.tab_excess_moves v where v.excess_id = e.id) h
      cross join lateral (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'kind', w.kind, 'cents', -w.cents,
              -- O sem desfecho antes e depois. O valor volta para o excedente aberto da comanda, se houver, e o
              -- que o consumo novo passou a dever é descontado. O de segunda ordem é próprio.
              'openBefore', o.cents,
              'openAfter', case when e.mp_order_id is null then greatest(0, b.paid - w.cents - b.total) else o.cents - w.cents end)
            order by a.created_at desc), '[]'::jsonb) as undo
        from public.money_actions a
        cross join lateral private.tab_totals(a.tab_id) b
        cross join lateral (select case when e.mp_order_id is not null then e.cents
          else coalesce((select y.cents from public.tab_excess y
            where y.tab_id = e.tab_id and y.mp_order_id is null and y.status = 'open'), 0) end as cents) o
        cross join lateral (select v.excess_id, v.kind, v.cents from public.tab_excess_moves v
          where v.tab_id = a.tab_id and v.kind = split_part(a.action, '.', 2) and v.created_at <= a.created_at
          order by v.id desc limit 1) w
        where a.tab_id = e.tab_id and a.action in ('excess.returned', 'excess.destined') and w.excess_id = e.id
          and not exists (select 1 from public.money_actions r where r.reverts = a.id)) u
      where e.establishment_id = est) x
      where x.status = 'open' or (x.undo <> '[]'::jsonb and x.recent <= 50)), '[]'::jsonb)) end
$$;

revoke execute on function public.money_records(uuid) from public;
grant execute on function public.money_records(uuid) to app_user;
