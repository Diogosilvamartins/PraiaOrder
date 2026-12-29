import { refundPanel, requestRefund, reviewRefund } from '@/features/online-payment/refunds'
/**
 * Estorno, contestação e saldo por estorno (T44 e T45, RF-15, RF-24, RF-27, RF-31, RF-32, RF-35, RNF-05 e
 * RNF-11 da SPEC pagamentos-duplicados-mercado-pago).
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/db/client'
import { saveAccount } from '@/features/online-payment/account'
import { reconcile, startPayment } from '@/features/online-payment/charges'
import { listCases, listWatch } from '@/features/online-payment/resolve'
import { act, listTabs } from '@/features/service/staff'
import { fakeMercadoPago } from '../fake-mercado-pago'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, root } from './helpers'

const REASON = 'Cliente recebeu o dinheiro de volta'
const EVIDENCE = 'Extrato de hoje, linha das 14h'

let mp: Awaited<ReturnType<typeof fakeMercadoPago>>
beforeAll(async () => {
  mp = await fakeMercadoPago()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
beforeEach(() => { Object.assign(mp.state, { card: 'paid', send: [], cancel: [], search: [], failOrders: false }) })
afterAll(async () => {
  vi.restoreAllMocks()
  await mp.close()
})

const tokens = { access_token: 'APP_USR-dono', refresh_token: 'TG-dono', user_id: '9', expires_in: 15_552_000, public_key: 'APP_USR-publica' }

/** Mesa com um pedido por preço informado (por padrão, R$ 25,00 e R$ 15,00), sem taxa de serviço. */
async function place(prices = [2500, 1500]) {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = 0 where id = ${id}`
  const owner = await member(id, 'owner')
  const manager = await member(id, 'manager')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning qr_token`
  expect(await saveAccount(owner, id, tokens)).toBe('ok')
  const hash = randomUUID()
  await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
  await identifyCustomer(hash)
  const orders: string[] = []
  for (const [index, cents] of prices.entries()) {
    const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents)
      values (${id}, ${category.id}, ${`Item ${index}`}, ${cents}) returning id`
    await getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid,
      ${JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])}::jsonb, '')`)
    const [row] = await root`select o.id from public.orders o join public.order_items i on i.order_id = o.id
      where o.establishment_id = ${id} and i.product_name = ${`Item ${index}`}`
    orders.push(row.id)
  }
  const [{ id: tabId }] = await root`select id from public.tabs where establishment_id = ${id}`
  return { id, owner, manager, hash, orders, tabId: tabId as string }
}
type Place = Awaited<ReturnType<typeof place>>

const pay = (p: Place, cents: number) => act(p.owner, { kind: 'pay', id: p.tabId, method: 'cash', cents, key: randomUUID() })
const cancel = async (p: Place, order: string) =>
  (await asUser(p.owner, sql`select public.cancel_order(${order}, ${REASON}) as r`))[0].r as string
const release = async (p: Place, user = p.owner) =>
  (await asUser(user, sql`select public.release_tab(${p.tabId}, ${REASON}) as r`))[0].r as string

const latestCharge = async (p: Place) =>
  (await root`select id from public.online_charges where establishment_id = ${p.id} order by created_at desc limit 1`)[0].id as string
const card = (p: Place, cents: number) => startPayment(p.hash,
  { kind: 'card', parts: 1, cents, token: 'tok_teste_123', method: 'master', type: 'credit_card', document: { type: 'CPF', number: '12345678909' } })

/** Cartão cobrado e já lançado na comanda. */
async function paid(p: Place, cents: number) {
  expect((await card(p, cents)).result).toBe('ok')
  return latestCharge(p)
}
/** Cartão sem resposta: a cobrança fica incerta, sem número da ordem. */
async function lost(p: Place, cents = 4000) {
  mp.state.card = 'lost'
  await card(p, cents)
  mp.state.card = 'paid'
  return latestCharge(p)
}

/** O estorno informado pelo Mercado Pago. `cents` é o total já devolvido; nulo quando ele não diz. */
const refunded = (charge: string, cents: number | null = null, total = cents === null) =>
  getDb().execute(sql`select private.charge_returned(${charge}, ${cents}::integer, ${total})`)
const partialUnknown = (charge: string) => refunded(charge, null, false)

const chargeRow = async (id: string) => (await root`select status, state, review_reason, mp_order_id from public.online_charges where id = ${id}`)[0]
const money = async (p: Place) => ({ ...(await root`select total, paid, refunded, reserved, available, refund_due, pending, excess
  from private.tab_money(${p.tabId})`)[0] })
const tab = async (p: Place) => (await root`select status, refund_due_cents from public.tabs where id = ${p.tabId}`)[0]
const listed = async (p: Place) => (await listTabs(p.owner, p.id)).find((t) => t.id === p.tabId)!
const returns = async (p: Place) => Array.from(await root`select source, cents from public.payment_returns where tab_id = ${p.tabId} order by created_at`)
  .map((r) => [r.source, r.cents])
const payments = async (p: Place) => Array.from(await root`select amount_cents from public.payments where tab_id = ${p.tabId} and voided_at is null order by created_at`)
  .map((r) => r.amount_cents as number)
const disputes = async (p: Place) => Array.from(await root`select status, cents from public.charge_disputes where tab_id = ${p.tabId}`)
  .map((r) => [r.status, r.cents])
const charges = async (p: Place) => (await root`select count(*)::int as n from public.online_charges where tab_id = ${p.tabId}`)[0].n as number
const feed = async (p: Place, user = p.manager) =>
  ((await asUser(user, sql`select public.staff_feed(${p.id}) as r`))[0].r as { alerts: string[] }).alerts
/** Consumo e estoque: estorno e contestação não podem mexer em nenhum dos dois. */
const goods = async (p: Place) => ({
  orders: Array.from(await root`select o.status, o.total_cents, i.quantity, i.unit_price_cents, i.progress from public.orders o
    join public.order_items i on i.order_id = o.id where o.tab_id = ${p.tabId} order by o.id, i.id`),
  stock: Array.from(await root`select id, stock from public.ingredients where establishment_id = ${p.id} order by id`),
})

describe('estorno em comanda aberta', () => {
  it('total: R$ 40,00 com R$ 20,00 pagos volta a dever R$ 40,00, com R$ 20,00 de saldo por estorno', async () => {
    const p = await place()
    const charge = await paid(p, 2000)
    const before = await goods(p)
    await refunded(charge)
    expect(await payments(p)).toEqual([2000])
    expect(await returns(p)).toEqual([['mercado_pago', 2000]])
    expect(await money(p)).toMatchObject({ total: 4000, paid: 2000, refunded: 2000, available: 4000, refund_due: 2000, pending: 0 })
    expect(await listed(p)).toMatchObject({ status: 'open', total: 4000, paid: 0, refundDue: 2000 })
    expect((await chargeRow(charge))).toMatchObject({ status: 'paid', state: 'refunded' })
    expect(await goods(p)).toEqual(before)
    expect(await charges(p)).toBe(1)
    expect((await feed(p)).some((a) => a.startsWith('estorno:'))).toBe(true)
    const waiter = await member(p.id, 'waiter')
    expect((await feed(p, waiter)).some((a) => a.startsWith('estorno:'))).toBe(false)
  })

  it('parcial: estorno de R$ 5,00 deixa R$ 25,00, e a parte de quem pagou aumenta R$ 5,00', async () => {
    const p = await place()
    const charge = await paid(p, 2000)
    const due = (await listed(p)).people[0]
    await refunded(charge, 500)
    const after = await listed(p)
    expect(after).toMatchObject({ total: 4000, paid: 1500, refundDue: 500 })
    expect(after.people[0]).toMatchObject({ paid: due.paid - 500, due: due.due + 500 })
    expect((await chargeRow(charge))).toMatchObject({ state: 'partially_refunded' })
  })

  it('aviso repetido e simultâneo deixa 1 registro; o total depois do parcial registra só o restante', async () => {
    const p = await place()
    const charge = await paid(p, 2000)
    await Promise.all([refunded(charge, 500), refunded(charge, 500), refunded(charge, 500)])
    await refunded(charge, 500)
    expect(await returns(p)).toEqual([['mercado_pago', 500]])
    await refunded(charge)
    await refunded(charge)
    // Um aviso antigo de parcial não desfaz o total.
    await refunded(charge, 500)
    expect(await returns(p)).toEqual([['mercado_pago', 500], ['mercado_pago', 1500]])
    expect(await money(p)).toMatchObject({ refunded: 2000, refund_due: 2000 })
  })

  it('parcial sem valor confirmado não muda saldo e gera alerta, 1 vez', async () => {
    const p = await place()
    const charge = await paid(p, 2000)
    await partialUnknown(charge)
    await partialUnknown(charge)
    expect(await returns(p)).toEqual([])
    expect(await money(p)).toMatchObject({ paid: 2000, refunded: 0, refund_due: 0, available: 2000 })
    expect((await chargeRow(charge))).toMatchObject({ state: 'partially_refunded', review_reason: 'partially_refunded' })
    expect(await feed(p)).toContain(`conferir:${charge}`)
    // Com o valor conferido, o saldo muda e o alerta sai.
    await refunded(charge, 500)
    expect(await money(p)).toMatchObject({ refunded: 500, refund_due: 500 })
    expect(await feed(p)).not.toContain(`conferir:${charge}`)
  })

  it.each([['cancelar e depois estornar', true], ['estornar e depois cancelar', false]])(
    'consumo cancelado: total R$ 40,00, pago R$ 30,00, %s deixa R$ 0,00 a pagar', async (_, cancelFirst) => {
      const p = await place([2000, 2000])
      const charge = await paid(p, 3000)
      if (cancelFirst) expect(await cancel(p, p.orders[1])).toBe('ok')
      await refunded(charge, 1000)
      if (!cancelFirst) expect(await cancel(p, p.orders[1])).toBe('ok')
      expect(await money(p)).toMatchObject({ total: 2000, available: 0, refund_due: 0, excess: 0 })
      expect((await listed(p)).refundDue).toBe(0)
    })

  it('o cancelamento abate primeiro o saldo por estorno', async () => {
    const p = await place([3500, 500])
    const charge = await paid(p, 3000)
    await refunded(charge, 1000)
    expect(await money(p)).toMatchObject({ available: 2000, refund_due: 1000 })
    expect(await cancel(p, p.orders[1])).toBe('ok')
    expect(await money(p)).toMatchObject({ total: 3500, available: 1500, refund_due: 500 })
  })

  it('o recebimento cobre primeiro o consumo não pago', async () => {
    const p = await place()
    const charge = await paid(p, 2000)
    await refunded(charge, 1000)
    expect(await money(p)).toMatchObject({ available: 3000, refund_due: 1000 })
    expect(await pay(p, 2000)).toBe('ok')
    expect(await money(p)).toMatchObject({ available: 1000, refund_due: 1000 })
    expect(await pay(p, 500)).toBe('ok')
    expect(await money(p)).toMatchObject({ available: 500, refund_due: 500 })
    expect(await pay(p, 500)).toBe('closed')
    expect(await tab(p)).toMatchObject({ status: 'closed', refund_due_cents: 0 })
  })

  it('estorno e recebimento ao mesmo tempo terminam coerentes', async () => {
    const p = await place()
    const charge = await paid(p, 2000)
    await Promise.all([refunded(charge), pay(p, 2000)])
    const after = await money(p)
    expect(after).toMatchObject({ total: 4000, paid: 4000, refunded: 2000 })
    // Recebido antes, a comanda fechou e o estorno vira pendência; depois, é saldo por estorno.
    expect((await tab(p)).status === 'closed' ? after.pending : after.refund_due).toBe(2000)
  })
})

describe('liberação da mesa com saldo por estorno', () => {
  it('só quando não há valor disponível além do saldo, sem mexer em consumo nem estoque', async () => {
    const p = await place()
    const charge = await paid(p, 2000)
    await refunded(charge, 1000)
    // Há R$ 20,00 de consumo não pago: isso se recebe.
    expect(await release(p)).toBe('stale')
    expect((await listed(p)).releasable).toBe(false)
    expect(await pay(p, 2000)).toBe('ok')
    expect((await listed(p)).releasable).toBe(true)
    const before = await goods(p)
    const waiter = await member(p.id, 'waiter')
    expect(await release(p, waiter)).toBe('forbidden')
    expect(await release(p, p.manager)).toBe('ok')
    expect(await tab(p)).toMatchObject({ status: 'closed', refund_due_cents: 0 })
    expect(await money(p)).toMatchObject({ pending: 1000 })
    expect((await listWatch(p.owner, p.id)).debts).toEqual([expect.objectContaining({ tabId: p.tabId, cents: 1000 })])
    expect(await goods(p)).toEqual(before)
  })
})

describe('estorno em comanda encerrada', () => {
  it('total: não reabre, e o consumo sem pagamento vira pendência, com baixa possível', async () => {
    const p = await place()
    const charge = await paid(p, 4000)
    expect((await tab(p)).status).toBe('closed')
    await refunded(charge)
    await refunded(charge)
    expect(await tab(p)).toMatchObject({ status: 'closed', refund_due_cents: 0 })
    expect(await money(p)).toMatchObject({ pending: 4000, refund_due: 0 })
    expect(await charges(p)).toBe(1)
    const [debt] = (await listWatch(p.owner, p.id)).debts
    expect(debt).toMatchObject({ tabId: p.tabId, cents: 4000, reason: 'Estorno no Mercado Pago' })
    expect((await asUser(p.owner, sql`select public.write_off_debt(${debt.id}, 'cortesia', ${REASON}, ${EVIDENCE}) as r`))[0].r).toBe('ok')
    expect(await money(p)).toMatchObject({ pending: 0 })
  })

  it('parcial com excedente: só o que passa do excedente vira pendência', async () => {
    const p = await place()
    const charge = await paid(p, 4000)
    expect(await cancel(p, p.orders[1])).toBe('ok')
    expect(await money(p)).toMatchObject({ total: 2500, excess: 1500 })
    await refunded(charge, 1000)
    expect(await money(p)).toMatchObject({ excess: 500, pending: 0 })
    await refunded(charge, 2000)
    expect(await money(p)).toMatchObject({ excess: 0, pending: 500 })
    expect((await tab(p)).status).toBe('closed')
  })

  it('pendência já aberta cresce com o estorno, no histórico', async () => {
    const p = await place()
    const charge = await paid(p, 2000)
    await refunded(charge, 500)
    expect(await pay(p, 2000)).toBe('ok')
    expect(await release(p)).toBe('ok')
    await refunded(charge)
    expect(await money(p)).toMatchObject({ pending: 2000 })
    expect(Array.from(await root`select kind, cents from public.tab_debt_moves where tab_id = ${p.tabId} order by id`)
      .map((m) => [m.kind, m.cents])).toEqual([['released', 500], ['refunded', 1500]])
  })
})

describe('devolução registrada à mão', () => {
  /** Comanda paga por cartão, com R$ 15,00 cancelados e a devolução deles registrada à mão. */
  async function returnedByHand(method: 'cash' | 'mercado_pago') {
    const p = await place()
    const charge = await paid(p, 4000)
    expect(await cancel(p, p.orders[1])).toBe('ok')
    const [{ id }] = await root`select id from public.tab_excess where tab_id = ${p.tabId} and status = 'open'`
    expect((await asUser(p.owner, sql`select public.resolve_excess(${id}, 'returned', 1500, ${method}, current_date - 1,
      null, null, ${REASON}, ${EVIDENCE}, ${randomUUID()}) as r`))[0].r).toBe('ok')
    return { p, charge }
  }

  it('a feita no Mercado Pago é absorvida pelo estorno confirmado', async () => {
    const { p, charge } = await returnedByHand('mercado_pago')
    await refunded(charge, 1500)
    expect(await money(p)).toMatchObject({ refunded: 1500, pending: 0, excess: 0 })
    await refunded(charge, 2000)
    expect(await money(p)).toMatchObject({ refunded: 2000, pending: 500 })
  })

  it('a feita em dinheiro é outro valor', async () => {
    const { p, charge } = await returnedByHand('cash')
    await refunded(charge, 1500)
    expect(await money(p)).toMatchObject({ refunded: 3000, pending: 1500 })
  })

  it('o estorno confirmado reduz o excedente sozinho', async () => {
    const p = await place()
    const charge = await paid(p, 4000)
    expect(await cancel(p, p.orders[1])).toBe('ok')
    await refunded(charge, 1500)
    expect(await money(p)).toMatchObject({ excess: 0, pending: 0 })
    expect(Array.from(await root`select status from public.tab_excess where tab_id = ${p.tabId}`).map((e) => e.status)).toEqual(['extinct'])
  })
})

type Seen = { est?: string; account?: string | null; cents?: number | null; order?: string | null; reference?: string | null; detail?: string }
/** A contestação como o Mercado Pago a informa. Sem nada em `seen`, todos os dados conferem com a cobrança. */
async function disputed(p: Place, charge: string, seen: Seen = {}) {
  const saved = (await chargeRow(charge)).mp_order_id as string | null
  const has = (key: keyof Seen) => key in seen
  const [row] = await getDb().execute(sql`select private.charge_disputed(${charge}, ${seen.detail ?? 'in_process'},
    ${seen.est ?? p.id}::uuid, ${has('account') ? seen.account! : '9'}::text, ${has('cents') ? seen.cents! : 4000}::integer,
    ${has('order') ? seen.order! : saved ?? `ORD-${charge}`}::text, ${has('reference') ? seen.reference! : charge}::text,
    ${'2026-12-20T10:00:00Z'}::timestamptz) as r`)
  return row.r as string
}

describe('contestação com pagamento registrado', () => {
  it.each<[string, Seen]>([
    ['ordem divergente', { order: 'ORD-OUTRA' }],
    ['ordem ausente', { order: null }],
    ['conta divergente', { account: '10' }],
    ['valor divergente', { cents: 4500 }],
    ['valor ausente', { cents: null }],
    ['referência divergente', { reference: 'outra' }],
    ['referência ausente', { reference: null }],
  ])('%s: preserva a venda e só registra a contestação depois da conferência', async (_, seen) => {
    const p = await place()
    const charge = await paid(p, 4000)
    const before = await money(p)
    expect(await disputed(p, charge, seen)).toBe('unmatched')
    expect(await disputes(p)).toEqual([])
    expect(await chargeRow(charge)).toMatchObject({ state: 'approved', review_reason: 'dispute_unmatched' })
    expect(await money(p)).toEqual(before)
    expect(await disputed(p, charge, { account: null })).toBe('recorded')
    expect(await chargeRow(charge)).toMatchObject({ state: 'disputed', review_reason: null })
    expect(await disputes(p)).toEqual([['in_process', 4000]])
  })

  it('em andamento não muda saldo nem cria pendência; o fim atualiza a mesma linha', async () => {
    const p = await place()
    const charge = await paid(p, 4000)
    const before = await money(p)
    expect(await disputed(p, charge)).toBe('recorded')
    await Promise.all([disputed(p, charge), disputed(p, charge), disputed(p, charge)])
    expect(await disputes(p)).toEqual([['in_process', 4000]])
    expect(await money(p)).toEqual(before)
    expect((await chargeRow(charge)).state).toBe('disputed')
    expect((await feed(p)).some((a) => a.startsWith('contestacao:'))).toBe(true)
    expect(await disputed(p, charge, { detail: 'settled' })).toBe('recorded')
    // Aviso antigo, depois do fim, não volta atrás.
    await disputed(p, charge)
    expect(await disputes(p)).toEqual([['settled', 4000]])
    expect((await chargeRow(charge)).state).toBe('dispute_closed')
    expect(await money(p)).toEqual(before)
    expect((await listWatch(p.owner, p.id)).debts).toEqual([])
  })

  it('o excedente de um pagamento em contestação é mostrado como tal', async () => {
    const p = await place()
    const charge = await paid(p, 4000)
    expect(await cancel(p, p.orders[1])).toBe('ok')
    expect((await listWatch(p.owner, p.id)).excess[0]).toMatchObject({ disputed: false })
    await disputed(p, charge)
    expect((await listWatch(p.owner, p.id)).excess[0]).toMatchObject({ disputed: true })
  })
})

describe('contestação sem pagamento registrado', () => {
  it('com tudo conferido, grava 1 pagamento e 1 contestação, mesmo com avisos simultâneos', async () => {
    const p = await place()
    const charge = await lost(p)
    const results = await Promise.all([disputed(p, charge), disputed(p, charge), disputed(p, charge)])
    expect(results).toEqual(['recorded', 'recorded', 'recorded'])
    expect(await payments(p)).toEqual([4000])
    expect(await disputes(p)).toEqual([['in_process', 4000]])
    expect((await chargeRow(charge))).toMatchObject({ status: 'paid', state: 'disputed', mp_order_id: `ORD-${charge}` })
    const [payment] = await root`select settled_at from public.payments where tab_id = ${p.tabId}`
    expect(payment.settled_at).toEqual(new Date('2026-12-20T10:00:00Z'))
    expect((await tab(p)).status).toBe('closed')
  })

  it('em comanda encerrada, o crédito não a reabre e vira excedente', async () => {
    const p = await place()
    const charge = await lost(p)
    expect(await pay(p, 4000)).toBe('closed')
    expect(await disputed(p, charge, { detail: 'settled' })).toBe('recorded')
    expect(await disputes(p)).toEqual([['settled', 4000]])
    expect((await tab(p)).status).toBe('closed')
    expect(await money(p)).toMatchObject({ excess: 4000 })
  })

  it.each<[string, Seen]>([
    ['conta recebedora diferente', { account: '10' }],
    ['conta recebedora ausente', { account: null }],
    ['valor diferente', { cents: 4500 }],
    ['valor ausente', { cents: null }],
    ['referência diferente', { reference: 'outra' }],
    ['referência ausente', { reference: null }],
    ['número da ordem ausente', { order: null }],
    ['número da ordem diferente do gravado', { order: 'ORD-2' }],
  ])('%s: nada de receita, e a cobrança vai para resolução manual, ainda reservada', async (name, seen) => {
    const p = await place()
    const charge = await lost(p)
    if (name.endsWith('do gravado')) await root`update public.online_charges set mp_order_id = ${`ORD-${charge}`}, status = 'pending' where id = ${charge}`
    expect(await disputed(p, charge, seen)).toBe('unmatched')
    expect(await disputed(p, charge, seen)).toBe('unmatched')
    expect(await payments(p)).toEqual([])
    expect(await disputes(p)).toEqual([])
    expect(await chargeRow(charge)).toMatchObject({ state: 'uncertain', review_reason: 'dispute_unmatched' })
    expect(await money(p)).toMatchObject({ reserved: 4000, paid: 0 })
    expect(Array.from(await root`select 1 from public.charge_events where charge_id = ${charge} and reason = 'dispute_unmatched'`)).toHaveLength(1)
    expect(await feed(p)).toContain(`conferir:${charge}`)
  })

  it('cobrança encerrada sem correspondência é marcada sem voltar a reservar', async () => {
    const p = await place()
    mp.state.card = 'review'
    await card(p, 4000)
    const charge = await latestCharge(p)
    await getDb().execute(sql`select private.move_charge(${charge}, 'refused', 'screen')`)
    expect(await disputed(p, charge, { account: null })).toBe('unmatched')
    expect(await chargeRow(charge)).toMatchObject({ status: 'ended', state: 'refused', review_reason: 'dispute_unmatched' })
    expect(await money(p)).toMatchObject({ reserved: 0 })
    expect(await feed(p)).toContain(`conferir:${charge}`)
  })

  it('cobrança de outro estabelecimento não é alterada', async () => {
    const p = await place()
    const other = await place()
    const charge = await lost(p)
    const before = await chargeRow(charge)
    expect(await disputed(p, charge, { est: other.id })).toBe('unknown')
    expect(await chargeRow(charge)).toEqual(before)
    expect(await payments(p)).toEqual([])
  })
})

describe('acesso', () => {
  it('a equipe não chama as funções nem lê a contestação', async () => {
    const p = await place()
    const charge = await paid(p, 2000)
    for (const query of [
      sql`select private.charge_returned(${charge}, 100, false)`,
      sql`select private.charge_disputed(${charge}, 'in_process', ${p.id}, '9', 2000, 'x', 'y', now())`,
      sql`select * from public.charge_disputes`,
    ]) expect(await errorCode(asUser(p.owner, query))).toBe('42501')
  })
})

/** Uma consulta nova, sem esperar o intervalo entre consultas. */
async function check(p: Place) {
  await root`update public.online_charges set checked_at = null where establishment_id = ${p.id}`
  await reconcile({ establishmentId: p.id })
}
const order = () => mp.orders[mp.orders.length - 1]
/** Pix gerado e ainda sem resultado no app. */
async function openPix(p: Place) {
  expect((await startPayment(p.hash, { kind: 'pix', parts: 1 })).result).toBe('ok')
  return latestCharge(p)
}

describe('conciliação: estorno', () => {
  it('soma somente devoluções processadas vinculadas ao pagamento da ordem', async () => {
    const p = await place()
    const charge = await openPix(p)
    mp.refund(order(), 'partial')
    const refunds = ['1.01', '3.99'].map((amount, i) => ({ id: 'R' + i, transaction_id: 'P1', status: 'processed', amount }))
    Object.assign(order(), { transactions: { payments: [{ id: 'P1' }], refunds } })
    await check(p)
    expect(await returns(p)).toEqual([['mercado_pago', 500]])
    expect(await chargeRow(charge)).toMatchObject({ state: 'partially_refunded', review_reason: null })
  })


  it('Pix pendente que aparece parcialmente estornado registra o valor original, sem mexer no saldo', async () => {
    const p = await place()
    const charge = await openPix(p)
    mp.refund(order(), 'partial')
    await check(p)
    await check(p)
    expect(await payments(p)).toEqual([4000])
    expect(await returns(p)).toEqual([])
    expect(await chargeRow(charge)).toMatchObject({ status: 'paid', state: 'partially_refunded', review_reason: 'partially_refunded' })
    expect(await feed(p)).toContain(`conferir:${charge}`)
  })

  it('cartão sem número da ordem, achado já com estorno parcial, registra o pagamento', async () => {
    const p = await place()
    const charge = await lost(p)
    mp.refund(order(), 'partial')
    await check(p)
    expect(await payments(p)).toEqual([4000])
    expect(await chargeRow(charge)).toMatchObject({ status: 'paid', state: 'partially_refunded', mp_order_id: order().id })
  })

  it('ordem já estornada sem pagamento encerra como estornada e libera o valor', async () => {
    const p = await place()
    const charge = await openPix(p)
    mp.refund(order())
    await check(p)
    expect(await chargeRow(charge)).toMatchObject({ status: 'ended', state: 'refunded' })
    expect(await payments(p)).toEqual([])
    expect(await money(p)).toMatchObject({ reserved: 0, available: 4000 })
  })
})

describe('conciliação: contestação sem pagamento', () => {
  it.each([['com número da ordem', openPix], ['sem número da ordem', lost]])(
    'cobrança de R$ 40,00 %s e ordem contestada de R$ 45,00 não geram pagamento', async (_, make) => {
      const p = await place()
      const charge = await make(p)
      mp.dispute(order())
      order().total_amount = '45.00'
      await check(p)
      await check(p)
      expect(await payments(p)).toEqual([])
      expect(await disputes(p)).toEqual([])
      expect(await chargeRow(charge)).toMatchObject({ state: 'uncertain', review_reason: 'dispute_unmatched' })
      expect(await money(p)).toMatchObject({ reserved: 4000 })
    })

  it('sem a conta recebedora na ordem, vai para resolução manual, com 1 marca em 3 consultas simultâneas', async () => {
    const p = await place()
    const charge = await openPix(p)
    mp.dispute(order(), 'settled')
    await root`update public.online_charges set checked_at = null where establishment_id = ${p.id}`
    await Promise.all([1, 2, 3].map(() => reconcile({ establishmentId: p.id })))
    await check(p)
    expect(await payments(p)).toEqual([])
    expect(Array.from(await root`select 1 from public.charge_events where charge_id = ${charge} and reason = 'dispute_unmatched'`)).toHaveLength(1)
    expect(await listCases(p.owner, p.id)).toEqual([expect.objectContaining({ id: charge, mark: 'dispute_unmatched' })])
    expect(await money(p)).toMatchObject({ reserved: 4000, paid: 0 })
  })

  it('falha na consulta mantém o caso pendente, sem virar falta de correspondência', async () => {
    const p = await place()
    const charge = await openPix(p)
    mp.orders.pop()
    await check(p)
    expect(await chargeRow(charge)).toMatchObject({ state: 'waiting_pix', review_reason: null })
  })

  it('cobrança marcada antes desta fase é reavaliada na consulta seguinte', async () => {
    const p = await place()
    const charge = await openPix(p)
    await getDb().execute(sql`select private.move_charge(${charge}, 'uncertain', 'screen', 'partially_refunded')`)
    mp.refund(order(), 'partial')
    await check(p)
    expect(await payments(p)).toEqual([4000])
    expect((await chargeRow(charge)).state).toBe('partially_refunded')
  })
})

describe('devolução voluntária pelo Mercado Pago', () => {
  it('isola estabelecimentos, exige dono e uma única autorização, e concilia uma vez', async () => {
    const p = await place()
    const other = await place()
    const charge = await paid(p, 2000)
    const ask = (cents: number, previous = 0) => requestRefund(p.manager, p.id, charge, cents, previous, REASON)
    expect(await refundPanel(other.owner, p.id)).toBeNull()
    expect(await requestRefund(other.owner, other.id, charge, 100, 0, REASON)).toBe('forbidden')
    expect(await ask(2001)).toBe('stale')
    expect((await Promise.all([ask(100), ask(100)])).sort()).toEqual(['ok', 'stale'])
    const request = (await refundPanel(p.owner, p.id))!.history[0]
    const approve = async (user: string) => (await asUser(user,
      sql`select public.review_order_refund(${p.id},${request.id},'approve',${REASON}) as r`))[0].r as { result: string }
    expect((await approve(p.manager)).result).toBe('forbidden')
    expect((await Promise.all([approve(p.owner), approve(p.owner)])).map(x => x.result).sort()).toEqual(['approve', 'stale'])
    expect(await ask(100)).toBe('stale')
    await refunded(charge, 100)
    await refunded(charge, 100)
    expect((await refundPanel(p.owner, p.id))!.history[0].state).toBe('confirmed')
    expect(await returns(p)).toEqual([['mercado_pago', 100]])
    expect(await ask(100)).toBe('stale')
    expect(await ask(1900, 100)).toBe('ok')
    const pending = (await refundPanel(p.owner, p.id))!.history[0]
    expect(await reviewRefund(p.owner, p.id, pending.id, 'reject', REASON)).toBe('ok')
    expect((await refundPanel(p.owner, p.id))!.history[0].state).toBe('rejected')
  })
  it('após perder a resposta, consultar só faz GET e a confirmação encerra a solicitação', async () => {
    const p = await place()
    const charge = await paid(p, 2000)
    const order = mp.orders.find(o => o.external_reference === charge)!
    Object.assign(order, { transactions: { payments: [{ id: 'PAY', amount: '20.00', status: 'processed' }] } })
    expect(await requestRefund(p.owner, p.id, charge, 2000, 0, REASON)).toBe('ok')
    const request = (await refundPanel(p.owner, p.id))!.history[0]
    const real = globalThis.fetch
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      if (String(url).endsWith('/refund')) return Promise.reject(new Error('sem resposta'))
      return real(url, init)
    })
    try {
      expect(await reviewRefund(p.owner, p.id, request.id, 'approve', REASON)).toBe('waiting')
      mp.refund(order)
      expect(await reviewRefund(p.owner, p.id, request.id, 'check', '')).toBe('ok')
      expect(spy.mock.calls.filter(([url]) => String(url).endsWith('/refund'))).toHaveLength(1)
      expect(await returns(p)).toEqual([['mercado_pago', 2000]])
    } finally {
      spy.mockRestore()
    }
  })
})
