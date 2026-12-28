/**
 * Cancelamento de venda, anulação de recebimento e cancelamento de Pix só por dono ou gerente
 * (T14, K1 e K2 da SPEC pagamentos-duplicados-mercado-pago). Tudo pelas funções do banco, como a aplicação chama.
 */
import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/db/client'
import { saveAccount } from '@/features/online-payment/account'
import { cancelPix } from '@/features/online-payment/cancel'
import { moneyAct } from '@/features/online-payment/resolve'
import { act } from '@/features/service/staff'
import { startPayment } from '@/features/online-payment/charges'
import { fakeMercadoPago, type FakeOrder, type Fault } from '../fake-mercado-pago'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, protectPayments, root } from './helpers'

const REASON = 'Cliente desistiu do pedido'
const ROLES = ['owner', 'manager', 'waiter', 'cashier', 'courier', 'bar', 'kitchen'] as const
/** Quem é da equipe e não autoriza nada que mexa em dinheiro. */
const STAFF = ['waiter', 'cashier', 'courier', 'bar', 'kitchen'] as const

const server = async <T>(query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r as T
const staff = async <T = string>(user: string, query: ReturnType<typeof sql>) => (await asUser(user, query))[0].r as T

/** Barraca com a equipe toda e uma mesa. Cada pedido custa R$ 40,00, sem taxa de serviço. */
async function makePlace() {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = 0 where id = ${id}`
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const people = Object.fromEntries(await Promise.all(ROLES.map(async (r) => [r, await member(id, r)]))) as Record<(typeof ROLES)[number], string>
  await asUser(people.owner, sql`select public.save_payment_account(${id}, '9001', 'cifrado', 'cifrado', now() + interval '90 days')`)
  let spots = 0
  /** Mesa nova com um cliente e um pedido. */
  const table = async () => {
    const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', ${String(++spots)}) returning id, qr_token`
    const hash = randomUUID()
    await server(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null}) as r`)
    await identifyCustomer(hash)
    await server(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])}::jsonb, '') as r`)
    const [order] = await root`select id, tab_id from public.orders where establishment_id = ${id} order by number desc limit 1`
    return { hash, order: order.id as string, tab: order.tab_id as string }
  }
  return { id, table, ...people }
}
type Place = Awaited<ReturnType<typeof makePlace>>

let a: Place
let b: Place
beforeAll(async () => { [a, b] = [await makePlace(), await makePlace()] })

const cancelOrder = (user: string, id: string, why: string | null = REASON) => staff(user, sql`select public.cancel_order(${id}, ${why}) as r`)
const rejectOrder = (user: string, id: string, why: string | null = REASON) => staff(user, sql`select public.reject_order(${id}, ${why}) as r`)
const decide = (user: string, id: string, approve: boolean, why: string | null = REASON) =>
  staff(user, sql`select public.decide_cancel(${id}, ${approve}, ${why}) as r`)
const voidPayment = (user: string, id: string, why: string | null = REASON) => staff(user, sql`select public.void_payment(${id}, ${why}) as r`)

const orderStatus = async (id: string) => (await root`select status from public.orders where id = ${id}`)[0].status as string
const voided = async (id: string) => (await root`select voided_at is not null as v from public.payments where id = ${id}`)[0].v as boolean
const logs = async (key: string, id: string) => Array.from(await root`select actor_id, action, details from public.audit_log
  where details ->> ${key} = ${id} and details ? 'result' order by id`)

const accept = async (order: string) => expect(await staff(a.owner, sql`select public.step_order(${order}, 'kitchen', 'pending', true) as r`)).toBe('ok')

/** Recebimento em dinheiro parcial, para a comanda continuar aberta, com o caixa aberto. */
async function paid(p: Place = a) {
  await asUser(p.owner, sql`select public.open_cash(${p.id}, 0)`)
  const t = await p.table()
  expect(await staff(p.cashier, sql`select public.add_payment(${t.tab}, 'cash', 1000, ${randomUUID()}) as r`)).toBe('ok')
  const [payment] = await root`select id, cash_session_id from public.payments where tab_id = ${t.tab}`
  return { ...t, payment: payment.id as string, cash: payment.cash_session_id as string }
}

const closeCash = async (p: Place) => {
  const [c] = await root`select id from public.cash_sessions where establishment_id = ${p.id} and closed_at is null`
  if (c) expect(await staff(p.owner, sql`select public.close_cash(${c.id}, 0, '') as r`)).toBe('ok')
}

/** Primeiro instante do dia de hoje no fuso da barraca, deslocado em segundos. */
const fromMidnight = (seconds: number) => root`(date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo')
  + make_interval(secs => ${seconds})`
const soldAt = (order: string, seconds: number) => root`update public.orders set created_at = ${fromMidnight(seconds)} where id = ${order}`
const paidAt = (payment: string, seconds: number) => root`update public.payments set created_at = ${fromMidnight(seconds)} where id = ${payment}`

describe('cancelar pedido', () => {
  it('dono e gerente da barraca cancelam com justificativa, e fica registrado quem, por quê e quanto', async () => {
    for (const role of ['owner', 'manager'] as const) {
      const { order } = await a.table()
      await accept(order)
      expect(await cancelOrder(a[role], order)).toBe('ok')
      expect(await orderStatus(order)).toBe('cancelled')
      const [log, ...rest] = await logs('order_id', order)
      expect(rest).toEqual([])
      expect(log).toMatchObject({
        actor_id: a[role], action: 'order.cancelled',
        details: { role, reason: REASON, result: 'ok', cents: 4000, before: 'preparing', after: 'cancelled' },
      })
    }
  })

  it('os outros papéis e os gestores de outra barraca são recusados, sem efeito e com registro', async () => {
    const { order } = await a.table()
    await accept(order)
    for (const user of [...STAFF.map((r) => a[r]), b.owner, b.manager]) {
      expect(await cancelOrder(user, order)).toBe('forbidden')
      expect(await decide(user, order, true)).toBe('forbidden')
      expect(await rejectOrder(user, order)).toBe('forbidden')
    }
    expect(await orderStatus(order)).toBe('preparing')
    const all = await logs('order_id', order)
    expect(all.map((l) => l.details.result)).toEqual(all.map(() => 'forbidden'))
    expect(all.length).toBeGreaterThanOrEqual(21)
  })

  it('papel revogado não cancela', async () => {
    const { order } = await a.table()
    const gone = await member(a.id, 'manager')
    await root`delete from public.memberships where user_id = ${gone}`
    expect(await cancelOrder(gone, order)).toBe('forbidden')
    expect(await orderStatus(order)).toBe('pending')
  })

  it('sem justificativa, curta, longa ou com número de cartão, CPF ou CNPJ responde `bad`, até para o dono', async () => {
    const { order } = await a.table()
    await accept(order)
    const bad = [null, '', '   ', 'curta     ', 'x'.repeat(501), 'cartão 4111 1111 1111 1111 do cliente', 'CPF 123.456.789-09 informado',
      'CPF 12345678909 informado', 'CNPJ 12.345.678/0001-95 informado']
    for (const why of bad) expect(await cancelOrder(a.owner, order, why)).toBe('bad')
    expect(await orderStatus(order)).toBe('preparing')
    // O texto recusado não vai para o histórico.
    for (const log of await logs('order_id', order)) expect(log.details.reason).toBeNull()
    expect(await cancelOrder(a.owner, order, 'Pedido 12 feito na mesa 3, em 12/12')).toBe('ok')
  })

  it('o gerente cancela só no dia local da venda; o dono, depois também', async () => {
    const late = await a.table()
    await soldAt(late.order, -1)
    expect(await cancelOrder(a.manager, late.order)).toBe('forbidden')
    expect(await rejectOrder(a.manager, late.order)).toBe('forbidden')
    expect(await orderStatus(late.order)).toBe('pending')
    const early = await a.table()
    await soldAt(early.order, 0)
    expect(await rejectOrder(a.manager, early.order)).toBe('ok')
    expect(await rejectOrder(a.owner, late.order)).toBe('ok')
  })

  it('data que não é a de hoje, mesmo no futuro, não serve de prova para o gerente', async () => {
    const t = await a.table()
    await soldAt(t.order, 3 * 86_400)
    expect(await cancelOrder(a.manager, t.order)).toBe('forbidden')
    expect(await cancelOrder(a.owner, t.order)).toBe('ok')
  })

  it('duas confirmações simultâneas cancelam uma vez só', async () => {
    const { order } = await a.table()
    const results = await Promise.all([cancelOrder(a.owner, order), cancelOrder(a.manager, order)])
    expect(results.sort()).toEqual(['ok', 'stale'])
    expect((await logs('order_id', order)).filter((l) => l.details.result === 'ok')).toHaveLength(1)
  })

  it('recusar pedido pendente anula a venda: é só de dono ou gerente', async () => {
    const { order } = await a.table()
    expect(await rejectOrder(a.waiter, order)).toBe('forbidden')
    // A migração board removeu a assinatura antiga. Se ainda existir no legado, o app não pode executá-la.
    const [old] = await root`select coalesce(has_function_privilege('app_user',
      to_regprocedure('public.decide_order(uuid,boolean)'), 'EXECUTE'), false) as executable`
    expect(old.executable).toBe(false)
    expect(await rejectOrder(a.cashier, order)).toBe('forbidden')
    expect(await orderStatus(order)).toBe('pending')
  })
})

describe('pedido de cancelamento do cliente', () => {
  const ask = (hash: string, order: string) => server<string>(sql`select private.ask_cancel(${hash}, ${order}, 'mistake') as r`)

  it('só solicita, mesmo com o pedido pendente: não muda consumo nem reserva', async () => {
    const t = await a.table()
    expect(await ask(t.hash, t.order)).toBe('ok')
    expect(await orderStatus(t.order)).toBe('pending')
    const [request] = await root`select status from public.cancel_requests where order_id = ${t.order}`
    expect(request.status).toBe('waiting')
  })

  it('aprovar é de dono ou gerente; o garçom só pode manter o pedido', async () => {
    const t = await a.table()
    await ask(t.hash, t.order)
    expect(await decide(a.waiter, t.order, true)).toBe('forbidden')
    expect(await decide(a.manager, t.order, true, null)).toBe('bad')
    expect(await orderStatus(t.order)).toBe('pending')
    expect(await decide(a.manager, t.order, true)).toBe('ok')
    expect(await orderStatus(t.order)).toBe('cancelled')
    const [customer] = await root`select session_id from public.orders where id = ${t.order}`
    expect((await logs('order_id', t.order)).at(-1)!.details).toMatchObject({ requester: customer.session_id, result: 'ok' })

    const kept = await a.table()
    await ask(kept.hash, kept.order)
    expect(await decide(a.waiter, kept.order, false, null)).toBe('ok')
    expect(await orderStatus(kept.order)).toBe('pending')
  })

  it('o gerente não aprova no dia seguinte', async () => {
    const t = await a.table()
    await ask(t.hash, t.order)
    await soldAt(t.order, -1)
    expect(await decide(a.manager, t.order, true)).toBe('forbidden')
    expect(await decide(a.owner, t.order, true)).toBe('ok')
  })
})

describe('anular recebimento', () => {
  it('dono e gerente anulam no dia com o caixa original aberto, com registro do caixa e do valor', async () => {
    for (const role of ['owner', 'manager'] as const) {
      const t = await paid()
      expect(await voidPayment(a[role], t.payment)).toBe('ok')
      expect(await voided(t.payment)).toBe(true)
      expect((await logs('payment_id', t.payment))[0]).toMatchObject({
        actor_id: a[role], action: 'payment.voided',
        details: { role, reason: REASON, result: 'ok', cents: 1000, cash_session_id: t.cash, before: 'received', after: 'voided' },
      })
    }
  })

  it('os outros papéis, outra barraca, sem justificativa: nada muda', async () => {
    const t = await paid()
    for (const user of [...STAFF.map((r) => a[r]), b.owner, b.manager]) expect(await voidPayment(user, t.payment)).toBe('forbidden')
    expect(await voidPayment(a.owner, t.payment, null)).toBe('bad')
    expect(await voidPayment(a.manager, t.payment, 'curta')).toBe('bad')
    expect(await voided(t.payment)).toBe(false)
  })

  it('o gerente não anula recebimento de ontem, mesmo com o caixa original aberto', async () => {
    const t = await paid()
    await paidAt(t.payment, -1)
    expect(await voidPayment(a.manager, t.payment)).toBe('forbidden')
    await paidAt(t.payment, 0)
    expect(await voidPayment(a.manager, t.payment)).toBe('ok')
  })

  it('caixa fechado no mesmo dia, mesmo com outro aberto no lugar, só o dono', async () => {
    const t = await paid()
    await closeCash(a)
    expect(await voidPayment(a.manager, t.payment)).toBe('forbidden')
    await asUser(a.cashier, sql`select public.open_cash(${a.id}, 0)`)
    expect(await voidPayment(a.manager, t.payment)).toBe('forbidden')
    expect(await voided(t.payment)).toBe(false)
    expect(await voidPayment(a.owner, t.payment)).toBe('ok')
  })

  it('sem vínculo com um caixa, só o dono', async () => {
    const t = await paid()
    await root`update public.payments set cash_session_id = null where id = ${t.payment}`
    expect(await voidPayment(a.manager, t.payment)).toBe('forbidden')
    expect(await voidPayment(a.owner, t.payment)).toBe('ok')
  })

  it('o fechamento concorrente do caixa é esperado, e o gerente é recusado mesmo com a tela já aberta', async () => {
    const t = await paid()
    let pending!: Promise<string>
    await root.begin(async (tx) => {
      await tx`select 1 from public.cash_sessions where id = ${t.cash} for update`
      pending = voidPayment(a.manager, t.payment)
      const first = await Promise.race([pending, new Promise((resolve) => setTimeout(() => resolve('esperando'), 400))])
      expect(first).toBe('esperando')
      await tx`update public.cash_sessions set closed_at = now(), expected_cents = 0, counted_cents = 0, note = '' where id = ${t.cash}`
    })
    expect(await pending).toBe('forbidden')
    expect(await voided(t.payment)).toBe(false)
  })

  it('duas anulações simultâneas anulam uma vez só', async () => {
    const t = await paid()
    const results = await Promise.all([voidPayment(a.owner, t.payment), voidPayment(a.manager, t.payment)])
    expect(results.sort()).toEqual(['ok', 'stale'])
  })
})

/** Mesa com um Pix de R$ 40,00 aberto, como fica depois do envio. */
async function openPix(p: Place = a, kind: 'pix' | 'card' = 'pix', order: string | null = randomUUID()) {
  const t = await p.table()
  const { id } = await server<{ id: string }>(sql`select private.start_charge(${t.hash}, 1, ${kind}, null::uuid, ${4000}::integer) as r`)
  await server(sql`select private.move_charge(${id}, ${order === null ? 'uncertain' : kind === 'pix' ? 'waiting_pix' : 'in_review'}, 'send', null, ${order}, 'codigo-pix') as r`)
  return { ...t, charge: id, mpOrder: order }
}
type Begun = { result: string; attempt?: string; order?: string; cents?: number; account?: string }
const begin = (user: string, est: string, charge: string, why: string | null = REASON) =>
  staff<Begun>(user, sql`select public.begin_pix_cancel(${est}, ${charge}, ${why}) as r`)
const finish = (attempt: string, outcome: string) => server<string>(sql`select private.finish_pix_cancel(${attempt}, ${outcome}) as r`)
const chargeRow = async (id: string) => (await root`select status, state from public.online_charges where id = ${id}`)[0]
const attempts = async (charge: string) => Array.from(await root`select actor_id, actor_role, reason, cents, requester, before_state, after_state, result, finished_at
  from public.charge_cancels where charge_id = ${charge} order by created_at`)

describe('começar o cancelamento de Pix', () => {
  it('dono ou gerente recebem uma tentativa; nada é liberado antes da prova', async () => {
    for (const role of ['owner', 'manager'] as const) {
      const c = await openPix()
      const begun = await begin(a[role], a.id, c.charge)
      expect(begun).toEqual({ result: 'go', attempt: expect.any(String), order: c.mpOrder, cents: 4000, kind: 'pix', charge: c.charge, account: '9001' })
      expect(await chargeRow(c.charge)).toMatchObject({ status: 'pending', state: 'waiting_pix' })
      const [customer] = await root`select session_id from public.online_charges where id = ${c.charge}`
      expect(await attempts(c.charge)).toEqual([expect.objectContaining({
        actor_id: a[role], actor_role: role, reason: REASON, cents: 4000, requester: customer.session_id,
        before_state: 'waiting_pix', result: null, finished_at: null,
      })])
    }
  })

  it('vale em qualquer nível da proteção', async () => {
    const p = await makePlace()
    await protectPayments(p.id, 'completa')
    const c = await openPix(p)
    expect((await begin(p.owner, p.id, c.charge)).result).toBe('go')
  })

  it('não depende do dia nem do caixa: o gerente cancela Pix pendente de ontem', async () => {
    const c = await openPix()
    await root`update public.online_charges set created_at = ${fromMidnight(-86_400)} where id = ${c.charge}`
    await closeCash(a)
    expect((await begin(a.manager, a.id, c.charge)).result).toBe('go')
  })

  it('duas confirmações simultâneas geram uma tentativa só', async () => {
    const c = await openPix()
    const results = await Promise.all([begin(a.owner, a.id, c.charge), begin(a.manager, a.id, c.charge)])
    expect(results.map((r) => r.result).sort()).toEqual(['go', 'waiting'])
    expect(await attempts(c.charge)).toHaveLength(1)
  })

  it('tentativa abandonada há mais de 60 s não impede outra', async () => {
    const c = await openPix()
    await begin(a.owner, a.id, c.charge)
    // Só para montar o cenário: o gatilho impede qualquer outra mudança na linha.
    await root.begin(async (tx) => {
      await tx`set local session_replication_role = replica`
      await tx`update public.charge_cancels set created_at = now() - interval '61 seconds' where charge_id = ${c.charge}`
    })
    expect((await begin(a.manager, a.id, c.charge)).result).toBe('go')
    expect((await attempts(c.charge)).map((x) => x.result)).toEqual(['waiting', null])
  })

  it('papéis sem permissão e gestores de outra barraca são recusados, sem tentativa e com registro', async () => {
    const c = await openPix()
    for (const user of [...STAFF.map((r) => a[r]), b.owner, b.manager]) expect(await begin(user, a.id, c.charge)).toEqual({ result: 'forbidden' })
    // Na própria barraca, a cobrança alheia não existe.
    expect(await begin(b.owner, b.id, c.charge)).toEqual({ result: 'stale' })
    expect(await attempts(c.charge)).toEqual([])
    expect((await logs('charge_id', c.charge)).map((l) => l.details.result)).toEqual([...Array(7).fill('forbidden'), 'stale'])
    expect(await chargeRow(c.charge)).toMatchObject({ status: 'pending', state: 'waiting_pix' })
  })

  it('sem justificativa responde `bad`; cartão e Pix sem ordem, `stale`; Pix pago, `paid`', async () => {
    const c = await openPix()
    expect(await begin(a.owner, a.id, c.charge, null)).toEqual({ result: 'bad' })
    expect(await begin(a.owner, a.id, (await openPix(a, 'card')).charge)).toEqual({ result: 'stale' })
    expect(await begin(a.owner, a.id, (await openPix(a, 'pix', null)).charge)).toEqual({ result: 'stale' })
    await server(sql`select private.move_charge(${c.charge}, 'approved', 'screen') as r`)
    expect(await begin(a.owner, a.id, c.charge)).toEqual({ result: 'paid' })
    expect(await attempts(c.charge)).toEqual([])
  })

  it('Pix marcado para resolução manual por ordem repetida ou estorno não sai por esta via', async () => {
    const c = await openPix()
    await root`update public.online_charges set review_reason = 'duplicate_order' where id = ${c.charge}`
    expect(await begin(a.owner, a.id, c.charge)).toEqual({ result: 'stale' })
  })
})

describe('concluir o cancelamento de Pix', () => {
  const started = async () => {
    const c = await openPix()
    return { ...c, attempt: (await begin(a.owner, a.id, c.charge)).attempt! }
  }

  it.each([['cancelled', 'ok', 'ended'], ['expired', 'ok', 'ended'], ['refused', 'ok', 'ended'], ['approved', 'paid', 'paid'], ['waiting', 'waiting', 'pending']])(
    'prova %s responde %s e deixa a cobrança %s', async (outcome, result, status) => {
      const c = await started()
      expect(await finish(c.attempt, outcome)).toBe(result)
      expect(await chargeRow(c.charge)).toMatchObject({ status })
      expect((await attempts(c.charge))[0]).toMatchObject({ result, after_state: outcome === 'waiting' ? 'waiting_pix' : outcome })
      expect((await root`select count(*)::int as n from public.payments where charge_id = ${c.charge}`)[0].n).toBe(outcome === 'approved' ? 1 : 0)
      expect((await logs('charge_id', c.charge)).at(-1)).toMatchObject({ actor_id: a.owner, action: 'pix.cancel', details: { result, cents: 4000 } })
    })

  it('a tentativa vale uma vez: repetir não troca o resultado', async () => {
    const c = await started()
    expect(await finish(c.attempt, 'waiting')).toBe('waiting')
    expect(await finish(c.attempt, 'cancelled')).toBe('waiting')
    expect(await chargeRow(c.charge)).toMatchObject({ status: 'pending' })
    expect(await finish(randomUUID(), 'cancelled')).toBe('stale')
  })

  it('crédito que chegou antes do cancelamento vence', async () => {
    const c = await started()
    await server(sql`select private.move_charge(${c.charge}, 'approved', 'screen') as r`)
    expect(await finish(c.attempt, 'cancelled')).toBe('paid')
    expect(await chargeRow(c.charge)).toMatchObject({ status: 'paid', state: 'approved' })
  })

  it('só o servidor conclui, e prova desconhecida é recusada', async () => {
    const c = await started()
    expect(await errorCode(asUser(a.owner, sql`select private.finish_pix_cancel(${c.attempt}, 'cancelled')`))).toBe('42501')
    expect(await errorCode(finish(c.attempt, 'qualquer'))).toBe('P0001')
    expect(await chargeRow(c.charge)).toMatchObject({ status: 'pending' })
  })
})

describe('acesso direto e histórico', () => {
  it('o cliente, pela conexão do app, não alcança nenhuma função de cancelamento', async () => {
    const id = randomUUID()
    for (const query of [sql`select public.cancel_order(${id}, ${REASON})`, sql`select public.reject_order(${id}, ${REASON})`,
      sql`select public.decide_cancel(${id}, true, ${REASON})`, sql`select public.void_payment(${id}, ${REASON})`,
      sql`select public.begin_pix_cancel(${a.id}, ${id}, ${REASON})`]) expect(await errorCode(getDb().execute(query))).toBe('42501')
  })

  it('a equipe não grava direto nas tabelas, nem nas tentativas', async () => {
    for (const query of [sql`update public.orders set status = 'cancelled'`, sql`update public.payments set voided_at = now()`,
      sql`update public.online_charges set status = 'ended'`, sql`insert into public.charge_cancels default values`,
      sql`select * from public.charge_cancels`, sql`insert into public.audit_log (action) values ('x')`,
      sql`select private.safe_text('x')`]) expect(await errorCode(asUser(a.owner, query))).toBe('42501')
  })

  it('o registro da decisão não é alterado nem apagado, nem pelo dono das tabelas', async () => {
    const t = await a.table()
    await rejectOrder(a.owner, t.order)
    const c = await openPix()
    await finish((await begin(a.owner, a.id, c.charge)).attempt!, 'cancelled')
    for (const query of [
      root`update public.audit_log set actor_id = null where details ->> 'order_id' = ${t.order}`,
      root`delete from public.audit_log where details ->> 'order_id' = ${t.order}`,
      root`update public.charge_cancels set reason = 'outro motivo qualquer' where charge_id = ${c.charge}`,
      root`delete from public.charge_cancels where charge_id = ${c.charge}`,
    ]) expect(await errorCode(query)).toBe('P0001')
  })

  it('tentativa em andamento só muda para ganhar o resultado', async () => {
    const c = await openPix()
    await begin(a.owner, a.id, c.charge)
    expect(await errorCode(root`update public.charge_cancels set actor_id = ${b.owner} where charge_id = ${c.charge}`)).toBe('P0001')
  })
})

describe('app anterior (mesmas assinaturas, sem justificativa)', () => {
  it('nenhuma via antiga anula venda ou recebimento; manter o pedido continua funcionando', async () => {
    const t = await paid()
    await server(sql`select private.ask_cancel(${t.hash}, ${t.order}, 'late') as r`)
    expect(await staff(a.owner, sql`select public.cancel_order(${t.order}) as r`)).toBe('bad')
    expect(await staff(a.owner, sql`select public.reject_order(${t.order}) as r`)).toBe('bad')
    expect(await staff(a.owner, sql`select public.decide_cancel(${t.order}, true) as r`)).toBe('bad')
    expect(await staff(a.owner, sql`select public.void_payment(${t.payment}) as r`)).toBe('bad')
    expect(await staff(a.waiter, sql`select public.cancel_order(${t.order}) as r`)).toBe('forbidden')
    expect(await orderStatus(t.order)).toBe('pending')
    expect(await voided(t.payment)).toBe(false)
    expect(await staff(a.waiter, sql`select public.decide_cancel(${t.order}, false) as r`)).toBe('ok')
  })
})

describe('cancelamento no Mercado Pago', () => {
  let mp: Awaited<ReturnType<typeof fakeMercadoPago>>
  let p: Place
  const logged: unknown[][] = []
  beforeAll(async () => {
    mp = await fakeMercadoPago()
    p = await makePlace()
    await saveAccount(p.owner, p.id, { access_token: 'APP_USR-dono', refresh_token: 'TG-dono', user_id: '9001', expires_in: 15_552_000 })
    vi.spyOn(console, 'error').mockImplementation((...args) => { logged.push(args) })
  })
  afterAll(async () => {
    vi.restoreAllMocks()
    await mp.close()
  })

  /** Mesa com um Pix criado de verdade no Mercado Pago de teste. */
  async function sentPix() {
    const t = await p.table()
    expect(await startPayment(t.hash, { kind: 'pix', parts: 1 })).toEqual({ result: 'ok' })
    const [row] = await root`select id, mp_order_id from public.online_charges where tab_id = ${t.tab}`
    const order = mp.orders.find((o) => o.id === row.mp_order_id)!
    return { ...t, charge: row.id as string, mp: order }
  }
  const cancel = (user: string, charge: string, reason: string | null = REASON) => cancelPix(user, p.id, charge, reason)
  const calls = (order: FakeOrder) => mp.requests.filter((r) => r.url.startsWith(`/v1/orders/${order.id}`)).map((r) => `${r.method} ${r.url.slice(`/v1/orders/${order.id}`.length)}`)
  const available = async (tab: string) => (await root`select reserved, available from private.tab_money(${tab})`)[0]

  it('confirmação do cancelamento libera o valor, com chave de idempotência própria', async () => {
    const c = await sentPix()
    expect(await available(c.tab)).toMatchObject({ reserved: 4000, available: 0 })
    expect(await cancel(p.manager, c.charge)).toBe('ok')
    expect(calls(c.mp)).toEqual(['POST /cancel'])
    const created = mp.requests.find((r) => r.method === 'POST' && r.url === '/v1/orders' && r.key === c.charge)
    const sent = mp.requests.find((r) => r.url === `/v1/orders/${c.mp.id}/cancel`)!
    expect(created).toBeDefined()
    expect(sent.key).toEqual(expect.any(String))
    expect(sent.key).not.toBe(c.charge)
    expect(await chargeRow(c.charge)).toEqual({ status: 'ended', state: 'cancelled' })
    expect(await available(c.tab)).toMatchObject({ reserved: 0, available: 4000 })
    expect((await attempts(c.charge))[0]).toMatchObject({ result: 'ok', after_state: 'cancelled' })
  })

  const unproven: [string, Fault][] = [
    ['404 order_not_found', { status: 404, code: 'order_not_found' }],
    ['409 cannot_cancel_order', { status: 409, code: 'cannot_cancel_order' }],
    ['409 idempotency_key_already_used', { status: 409, code: 'idempotency_key_already_used' }],
    ['409 idempotency_key_already_used depois de atendido', { status: 409, code: 'idempotency_key_already_used', applied: true }],
    ['500', { status: 500 }],
    ['429', { status: 429, retryAfter: 30 }],
    ['resposta desconhecida', { status: 418, code: 'novidade' }],
    ['conexão derrubada', {}],
    ['conexão derrubada depois de cancelar', { applied: true }],
  ]
  it.each(unproven)('%s não libera o valor por suposição', async (_name, fault) => {
    const c = await sentPix()
    mp.state.cancel.push(fault)
    expect(await cancel(p.owner, c.charge)).toBe('waiting')
    expect(await chargeRow(c.charge)).toEqual({ status: 'pending', state: 'waiting_pix' })
    expect(await available(c.tab)).toMatchObject({ reserved: 4000, available: 0 })
    expect((await attempts(c.charge))[0].result).toBe('waiting')
  })

  it('200 sem a situação cancelada não é prova', async () => {
    const c = await sentPix()
    mp.state.cancel.push({ status: 200 })
    expect(await cancel(p.owner, c.charge)).toBe('waiting')
    expect(await chargeRow(c.charge)).toMatchObject({ status: 'pending' })
  })

  it.each([['canceled', 'canceled', 'cancelled'], ['canceled', 'expired', 'expired'], ['failed', 'failed', 'refused']])(
    'ordem já cancelada: a consulta mostra %s/%s e libera', async (status, detail, state) => {
      const c = await sentPix()
      mp.state.cancel.push({ status: 409, code: 'order_already_canceled' })
      mp.set(c.mp, status, detail)
      expect(await cancel(p.owner, c.charge)).toBe('ok')
      expect(calls(c.mp)).toEqual(['POST /cancel', 'GET '])
      expect(await chargeRow(c.charge)).toEqual({ status: 'ended', state })
    })

  it('ordem já cancelada sem confirmação na consulta mantém a reserva', async () => {
    const c = await sentPix()
    mp.state.cancel.push({ status: 409, code: 'order_already_canceled' })
    expect(await cancel(p.owner, c.charge)).toBe('waiting')
    expect(await chargeRow(c.charge)).toMatchObject({ status: 'pending' })
  })

  it('Pix pago antes do cancelamento entra na comanda uma vez e responde `paid`', async () => {
    const c = await sentPix()
    mp.pay(c.mp)
    expect(await cancel(p.owner, c.charge)).toBe('paid')
    expect(await chargeRow(c.charge)).toEqual({ status: 'paid', state: 'approved' })
    expect((await root`select count(*)::int as n from public.payments where charge_id = ${c.charge}`)[0].n).toBe(1)
    expect(await cancel(p.owner, c.charge)).toBe('paid')
  })

  it('dono e gerente ao mesmo tempo: uma chamada ao Mercado Pago só', async () => {
    const c = await sentPix()
    mp.state.delay = 100
    try {
      const results = await Promise.all([cancel(p.owner, c.charge), cancel(p.manager, c.charge)])
      expect(results.sort()).toEqual(['ok', 'waiting'])
    } finally { mp.state.delay = 0 }
    expect(calls(c.mp)).toEqual(['POST /cancel'])
  })

  it('nenhuma transação fica aberta durante a chamada: outra sessão trava a comanda', async () => {
    const c = await sentPix()
    mp.state.delay = 1500
    try {
      const running = cancel(p.owner, c.charge)
      await vi.waitFor(() => expect(calls(c.mp)).toEqual(['POST /cancel']))
      await root.begin(async (tx) => { await tx`select 1 from public.tabs where id = ${c.tab} for update nowait` })
      expect(await running).toBe('ok')
    } finally { mp.state.delay = 0 }
  })

  it('quem não tem permissão, cliente incluído, não chega ao Mercado Pago', async () => {
    const c = await sentPix()
    for (const user of [...STAFF.map((r) => p[r]), a.owner, randomUUID()]) expect(await cancel(user, c.charge)).toBe('forbidden')
    expect(await cancel(p.owner, c.charge, null)).toBe('bad')
    expect(await cancel(p.owner, randomUUID())).toBe('stale')
    expect(calls(c.mp)).toEqual([])
    expect(await chargeRow(c.charge)).toMatchObject({ status: 'pending' })
  })

  describe('ação `cancel-pix` da equipe (CT-07)', () => {
    const body = (charge: string, extra: object = {}) => ({ kind: 'cancel-pix', id: charge, reason: REASON, ...extra })

    it('dono e gerente cancelam, e a resposta diz o que aconteceu', async () => {
      for (const role of ['owner', 'manager'] as const) {
        const c = await sentPix()
        expect(await moneyAct(p[role], p.id, body(c.charge))).toEqual({ result: 'ok' })
        expect(await moneyAct(p[role], p.id, body(c.charge))).toEqual({ result: 'stale' })
      }
      const paidPix = await sentPix()
      mp.pay(paidPix.mp)
      expect(await moneyAct(p.owner, p.id, body(paidPix.charge))).toEqual({ result: 'paid' })
    })

    it('não aceita valor, autorizador nem data do corpo, e exige a justificativa', async () => {
      const c = await sentPix()
      for (const extra of [{ cents: 1 }, { userId: p.owner }, { actor: p.owner }, { date: '2020-01-01' }]) {
        expect(await moneyAct(p.waiter, p.id, body(c.charge, extra))).toEqual({ result: 'bad' })
      }
      expect(await moneyAct(p.owner, p.id, { kind: 'cancel-pix', id: c.charge })).toEqual({ result: 'bad' })
      expect(await moneyAct(p.owner, p.id, body('x'))).toEqual({ result: 'bad' })
      expect(await moneyAct(p.owner, 'x', body(c.charge))).toEqual({ result: 'bad' })
      expect(calls(c.mp)).toEqual([])
    })

    it('troca de barraca ou de papel depois de abrir a tela é recusada sem chamar o Mercado Pago', async () => {
      const c = await sentPix()
      const manager = await member(p.id, 'manager')
      expect(await moneyAct(manager, a.id, body(c.charge))).toEqual({ result: 'forbidden' })
      expect(await moneyAct(a.owner, a.id, body(c.charge))).toEqual({ result: 'stale' })
      await root`update public.memberships set role = 'waiter' where establishment_id = ${p.id} and user_id = ${manager}`
      expect(await moneyAct(manager, p.id, body(c.charge))).toEqual({ result: 'forbidden' })
      expect(calls(c.mp)).toEqual([])
    })
  })

  it('as ações de venda repassam a justificativa e respeitam o papel atual', async () => {
    const t = await p.table()
    expect(await act(p.waiter, { kind: 'reject', id: t.order, reason: REASON })).toBe('forbidden')
    expect(await act(p.manager, { kind: 'reject', id: t.order })).toBe('bad')
    expect(await act(p.manager, { kind: 'reject', id: t.order, reason: 'x'.repeat(601) })).toBe('bad')
    expect(await orderStatus(t.order)).toBe('pending')
    expect(await act(p.manager, { kind: 'reject', id: t.order, reason: REASON })).toBe('ok')
  })

  it('não existe rota de cliente que cancele Pix', () => {
    const routes = readdirSync('src/app', { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f))
    const callers = routes.filter((f) => /cancelPix|moneyAct|begin_pix_cancel/.test(readFileSync(`src/app/${f}`, 'utf8')))
    expect(callers).toEqual(['e/[establishmentId]/pagamentos/acao/route.ts'])
    // Somente a interface de comandas da equipe pode solicitar esta ação.
    const buttons = routes.filter((f) => /cancel-pix/.test(readFileSync(`src/app/${f}`, 'utf8')))
    expect(buttons).toEqual(['e/[establishmentId]/comandas/pay.tsx'])
  })

  it('sem a chave da conta que gerou o Pix, nada é chamado e o valor continua reservado', async () => {
    const c = await sentPix()
    await root`update public.online_charges set mp_user_id = 'outra' where id = ${c.charge}`
    expect(await cancel(p.owner, c.charge)).toBe('waiting')
    expect(calls(c.mp)).toEqual([])
    expect(await chargeRow(c.charge)).toMatchObject({ status: 'pending' })
  })

  it('o log leva só código, mensagem sanitizada e id interno', () => {
    expect(logged.length).toBeGreaterThan(0)
    expect(JSON.stringify(logged)).not.toMatch(/APP_USR|TG-|PIX|@/)
  })

  it('o app não cancela Pix sozinho por tempo', async () => {
    const c = await sentPix()
    await root`update public.online_charges set created_at = now() - interval '1 day', expires_at = now() - interval '23 hours' where id = ${c.charge}`
    const { reconcile } = await import('@/features/online-payment/charges')
    await reconcile({ establishmentId: p.id })
    expect(calls(c.mp).filter((x) => x.includes('cancel'))).toEqual([])
  })
})
