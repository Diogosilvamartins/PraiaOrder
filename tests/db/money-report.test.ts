/**
 * Relatório financeiro separado (T60, RF-24, RF-34, RF-35 e RF-44 da SPEC pagamentos-duplicados-mercado-pago).
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/db/client'
import { today } from '@/features/day'
import { saveAccount } from '@/features/online-payment/account'
import { startPayment } from '@/features/online-payment/charges'
import { salesReport } from '@/features/reports/report'
import { act } from '@/features/service/staff'
import { fakeMercadoPago } from '../fake-mercado-pago'
import { asUser, identifyCustomer, member, newEstablishment, root } from './helpers'

const REASON = 'Conferido com o responsável do turno'
const EVIDENCE = 'Extrato de hoje, linha das 14h'
const MARCH = ['2026-03-01', '2026-03-31'] as const
const APRIL = ['2026-04-01', '2026-04-30'] as const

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

async function barraca() {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = 0 where id = ${id}`
  const owner = await member(id, 'owner')
  const manager = await member(id, 'manager')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  expect(await saveAccount(owner, id, tokens)).toBe('ok')
  return { id, owner, manager, category: category.id as string, sector: sector.id as string, spots: 0 }
}
type Barraca = Awaited<ReturnType<typeof barraca>>

/** Mesa nova com um pedido de `cents`. */
async function table(b: Barraca, cents: number) {
  const label = String(++b.spots)
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${b.id}, ${b.sector}, 'table', ${label}) returning qr_token`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents)
    values (${b.id}, ${b.category}, ${`Item ${label}`}, ${cents}) returning id`
  const hash = randomUUID()
  await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
  await identifyCustomer(hash)
  await getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid,
    ${JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])}::jsonb, '')`)
  const [order] = await root`select o.id, o.tab_id from public.orders o join public.order_items i on i.order_id = o.id
    where o.establishment_id = ${b.id} and i.product_name = ${`Item ${label}`}`
  return { hash, order: order.id as string, tab: order.tab_id as string }
}
type Table = Awaited<ReturnType<typeof table>>

const pay = async (b: Barraca, t: Table, cents: number) =>
  expect(['ok', 'closed']).toContain(await act(b.owner, { kind: 'pay', id: t.tab, method: 'cash', cents, key: randomUUID() }))

const startCard = (t: Table, cents: number) => startPayment(t.hash,
  { kind: 'card', parts: 1, cents, token: 'tok_teste_123', method: 'master', type: 'credit_card', document: { type: 'CPF', number: '12345678909' } })
const chargeOf = async (t: Table) => (await root`select id from public.online_charges where tab_id = ${t.tab}`)[0].id as string
async function paidByCard(t: Table, cents: number) {
  expect((await startCard(t, cents)).result).toBe('ok')
  return chargeOf(t)
}
const refunded = (charge: string, cents: number | null, full = false) =>
  getDb().execute(sql`select private.charge_returned(${charge}, ${cents}::integer, ${full})`)

/** Comanda fechada devendo tudo, como a liberação da mesa deixa. */
async function owing(b: Barraca, cents: number) {
  const t = await table(b, cents)
  await root`update public.tabs set status = 'closed', closed_at = now() where id = ${t.tab}`
  const [{ id: debt }] = await root`insert into public.tab_debts (establishment_id, tab_id) values (${b.id}, ${t.tab}) returning id`
  await root`insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, actor_id, actor_role, reason)
    values (${b.id}, ${debt}, ${t.tab}, 'released', ${cents}, ${b.owner}, 'owner', ${REASON})`
  return { ...t, debt: debt as string }
}
const writeOff = async (b: Barraca, debt: string, category: 'prejuizo' | 'cortesia') =>
  expect((await asUser(b.owner, sql`select public.write_off_debt(${debt}, ${category}, ${REASON}, ${EVIDENCE}) as r`))[0].r).toBe('ok')
const receive = async (b: Barraca, debt: string, cents: number) =>
  expect((await asUser(b.owner, sql`select public.receive_debt(${debt}, 'cash', ${cents}, ${randomUUID()}, ${REASON}, ${EVIDENCE}) as r`))[0].r).toBe('ok')
const revert = async (b: Barraca, tab: string, action: string) => {
  const [{ id }] = await root`select id from public.money_actions where tab_id = ${tab} and action = ${action} order by created_at desc limit 1`
  expect((await asUser(b.owner, sql`select public.revert_action(${id}, ${REASON}, ${EVIDENCE}) as r`))[0].r).toBe('ok')
}

/** Leva pedido, pagamentos e lançamentos da comanda para outro dia. O histórico é congelado: só o teste o move. */
const moveTo = (tab: string, day: string, only?: 'payments' | 'moves') => root.begin(async (tx) => {
  await tx`set local session_replication_role = replica`
  const at = `${day}T12:00:00-03:00`
  if (only !== 'moves') await tx`update public.payments set created_at = ${at} where tab_id = ${tab}`
  if (only !== 'payments') await tx`update public.tab_debt_moves set created_at = ${at} where tab_id = ${tab}`
  if (!only) {
    await tx`update public.tab_debts set created_at = ${at} where tab_id = ${tab}`
    await tx`update public.orders set created_at = ${at} where tab_id = ${tab}`
  }
})

const report = async (b: Barraca, from: string = today(), to: string = from, user = b.owner) => (await salesReport(user, b.id, from, to))!
const money = async (b: Barraca, from?: string, to?: string) => (await report(b, from, to)).money
const zero = {
  gross: 0, returned: 0, returnedToCheck: 0, net: 0, disputed: 0, disputedToCheck: { cents: 0, unknown: 0 }, excess: 0, destined: 0,
  pending: 0, loss: 0, courtesy: 0, recoveredLoss: 0, recoveredCourtesy: 0, lossNet: 0, courtesyNet: 0,
}

describe('bruto, devolvido e líquido', () => {
  it('R$ 100,00 recebidos, estorno total de R$ 30,00 e parcial de R$ 10,00 mostram líquido de R$ 60,00', async () => {
    const b = await barraca()
    const full = await table(b, 3000)
    const part = await table(b, 2000)
    const rest = await table(b, 5000)
    const first = await paidByCard(full, 3000)
    const second = await paidByCard(part, 2000)
    await pay(b, rest, 5000)
    expect(await money(b)).toEqual({ ...zero, gross: 10_000, net: 10_000 })
    await refunded(first, null, true)
    await refunded(second, 1000)
    // As comandas quitadas já estavam fechadas: o devolvido volta a ser devido como pendência, à parte.
    expect(await money(b)).toEqual({ ...zero, gross: 10_000, returned: 4000, net: 6000, pending: 4000 })
  })

  it('o estorno entra na data em que ocorreu e não muda o bruto do período anterior', async () => {
    const b = await barraca()
    const t = await table(b, 3000)
    const charge = await paidByCard(t, 3000)
    await moveTo(t.tab, '2026-03-10')
    await refunded(charge, null, true)
    expect(await money(b, ...MARCH)).toEqual({ ...zero, gross: 3000, net: 3000 })
    expect(await money(b)).toEqual({ ...zero, returned: 3000, net: -3000, pending: 3000 })
  })

  it('devolução registrada à mão e depois confirmada pelo Mercado Pago conta 1 vez, na primeira data', async () => {
    const b = await barraca()
    const t = await table(b, 4000)
    const charge = await paidByCard(t, 4000)
    await moveTo(t.tab, '2026-03-10')
    expect(await asUser(b.owner, sql`select public.cancel_order(${t.order}, ${REASON}) as r`)).toEqual([{ r: 'ok' }])
    const [excess] = await root`select id from public.tab_excess where tab_id = ${t.tab} and status = 'open'`
    expect((await asUser(b.owner, sql`select public.resolve_excess(${excess.id}, 'returned', 1000, 'mercado_pago', '2026-03-12'::date,
      null, null, ${REASON}, ${EVIDENCE}, ${randomUUID()}) as r`))[0].r).toBe('ok')
    await refunded(charge, 1500)
    expect(await money(b, ...MARCH)).toMatchObject({ returned: 1000, net: 3000 })
    expect(await money(b)).toMatchObject({ returned: 500, net: -500 })
  })

  it('estorno sem valor confirmado fica a conferir, sem mudar o devolvido', async () => {
    const b = await barraca()
    const t = await table(b, 2000)
    await refunded(await paidByCard(t, 2000), null)
    expect(await money(b)).toEqual({ ...zero, gross: 2000, net: 2000, returnedToCheck: 1 })
  })

  it('pagamento anulado não conta', async () => {
    const b = await barraca()
    const t = await table(b, 2000)
    await pay(b, t, 500)
    const [p] = await root`select id from public.payments where tab_id = ${t.tab}`
    expect((await asUser(b.owner, sql`select public.void_payment(${p.id}, ${REASON}) as r`))[0].r).toBe('ok')
    expect(await money(b)).toEqual(zero)
  })
})

describe('contestação', () => {
  const dispute = async (charge: string, b: Barraca, detail: string) => {
    const [row] = await root`select mp_order_id from public.online_charges where id = ${charge}`
    return (await getDb().execute(sql`select private.charge_disputed(
      ${charge}, ${detail}, ${b.id}, '9', 2000, ${row.mp_order_id}, ${charge}) as r`))[0].r as string
  }

  it('em andamento aparece em separado, fora do devolvido e do prejuízo; concluída vai para "a conferir"', async () => {
    const b = await barraca()
    const t = await table(b, 2000)
    const charge = await paidByCard(t, 2000)
    expect(await dispute(charge, b, 'in_process')).toBe('recorded')
    expect(await money(b)).toEqual({ ...zero, gross: 2000, net: 2000, disputed: 2000 })
    expect(await dispute(charge, b, 'settled')).toBe('recorded')
    expect(await money(b)).toEqual({ ...zero, gross: 2000, net: 2000, disputedToCheck: { cents: 2000, unknown: 0 } })
  })

  it('sem correspondência segura, fica a conferir sem valor, fora do recebido', async () => {
    const b = await barraca()
    const t = await table(b, 2000)
    mp.state.card = 'lost'
    await startCard(t, 2000)
    const charge = await chargeOf(t)
    expect(await dispute(charge, b, 'in_process')).toBe('unmatched')
    expect(await money(b)).toEqual({ ...zero, disputedToCheck: { cents: 0, unknown: 1 } })
  })
})

describe('pendência, prejuízo e cortesia', () => {
  it('R$ 30,00 de prejuízo e R$ 12,00 de cortesia em linhas separadas, sem mudar o recebido nem o pendente', async () => {
    const b = await barraca()
    const lost = await owing(b, 3000)
    const gift = await owing(b, 1200)
    expect(await money(b)).toEqual({ ...zero, pending: 4200 })
    await writeOff(b, lost.debt, 'prejuizo')
    await writeOff(b, gift.debt, 'cortesia')
    expect(await money(b)).toEqual({ ...zero, loss: 3000, lossNet: 3000, courtesy: 1200, courtesyNet: 1200 })
  })

  it('baixa revertida sai do prejuízo e volta a ser pendência', async () => {
    const b = await barraca()
    const p = await owing(b, 3000)
    await writeOff(b, p.debt, 'prejuizo')
    await revert(b, p.tab, 'debt.write_off')
    expect(await money(b)).toEqual({ ...zero, pending: 3000 })
  })

  it('recuperação revertida não conta', async () => {
    const b = await barraca()
    const p = await owing(b, 4000)
    await writeOff(b, p.debt, 'prejuizo')
    await receive(b, p.debt, 1500)
    expect(await money(b)).toEqual({ ...zero, gross: 1500, net: 1500, loss: 4000, recoveredLoss: 1500, lossNet: 2500 })
    await revert(b, p.tab, 'debt.receive')
    expect(await money(b)).toEqual({ ...zero, loss: 4000, lossNet: 4000 })
  })

  it('baixa em março e recuperação em abril contam 1 vez, e a venda também', async () => {
    const b = await barraca()
    const p = await owing(b, 4000)
    await writeOff(b, p.debt, 'prejuizo')
    await moveTo(p.tab, '2026-03-10')
    await receive(b, p.debt, 4000)
    // Só o recebimento e o lançamento dele vão para abril: a baixa fica em março.
    await root.begin(async (tx) => {
      await tx`set local session_replication_role = replica`
      await tx`update public.payments set created_at = '2026-04-05T12:00:00-03:00' where tab_id = ${p.tab}`
      await tx`update public.tab_debt_moves set created_at = '2026-04-05T12:00:00-03:00' where tab_id = ${p.tab} and payment_id is not null`
    })
    expect(await money(b, ...MARCH)).toEqual({ ...zero, loss: 4000, lossNet: 4000 })
    expect(await money(b, ...APRIL)).toEqual({ ...zero, gross: 4000, net: 4000, recoveredLoss: 4000 })
    expect(await money(b, MARCH[0], APRIL[1])).toEqual({ ...zero, gross: 4000, net: 4000, loss: 4000, recoveredLoss: 4000 })
    const both = await report(b, MARCH[0], APRIL[1])
    expect(both.orders).toBe(1)
    expect(both.days.reduce((t, d) => t + d.revenue, 0)).toBe(4000)
  })

  it('a data de aprovação informada vale no lugar da do registro', async () => {
    const b = await barraca()
    const p = await owing(b, 4000)
    await writeOff(b, p.debt, 'prejuizo')
    await receive(b, p.debt, 4000)
    await root`update public.payments set settled_at = '2026-04-05T12:00:00-03:00' where tab_id = ${p.tab}`
    expect(await money(b, ...APRIL)).toEqual({ ...zero, gross: 4000, net: 4000, recoveredLoss: 4000 })
    // A baixa é de hoje, e o dinheiro que a recuperou é anterior: até o fim de hoje não resta prejuízo.
    expect(await money(b)).toEqual({ ...zero, loss: 4000 })
  })
})

describe('excedente e destinação', () => {
  it('aparecem em separado, fora da venda', async () => {
    const b = await barraca()
    const t = await table(b, 4000)
    await pay(b, t, 1000)
    expect(await asUser(b.owner, sql`select public.cancel_order(${t.order}, ${REASON}) as r`)).toEqual([{ r: 'ok' }])
    const [excess] = await root`select id from public.tab_excess where tab_id = ${t.tab} and status = 'open'`
    expect(await money(b)).toEqual({ ...zero, gross: 1000, net: 1000, excess: 1000 })
    expect((await asUser(b.owner, sql`select public.resolve_excess(${excess.id}, 'destined', 600, null, ${today()}::date,
      'Gorjeta para a equipe', 'Disse no balcão que deixava', ${REASON}, ${EVIDENCE}, ${randomUUID()}) as r`))[0].r).toBe('ok')
    expect(await money(b)).toEqual({ ...zero, gross: 1000, net: 1000, excess: 400, destined: 600 })
    expect((await report(b)).days).toEqual([])
    await revert(b, t.tab, 'excess.destined')
    expect(await money(b)).toEqual({ ...zero, gross: 1000, net: 1000, excess: 1000 })
  })
})

describe('o que não muda, e quem vê', () => {
  it('a comissão é a mesma antes e depois da baixa', async () => {
    const b = await barraca()
    await root`update public.establishments set commission_percent = 10 where id = ${b.id}`
    const waiter = await member(b.id, 'waiter')
    const p = await owing(b, 3000)
    await root`update public.orders set status = 'delivered', approved_by = ${waiter} where tab_id = ${p.tab}`
    const before = (await report(b)).waiters
    expect(before[0].commission).toBe(300)
    await writeOff(b, p.debt, 'cortesia')
    expect((await report(b)).waiters).toEqual(before)
  })

  it('só dono e gerente veem, e um estabelecimento não entra no outro', async () => {
    const b = await barraca()
    const other = await barraca()
    const p = await owing(b, 3000)
    await writeOff(b, p.debt, 'prejuizo')
    expect((await salesReport(b.manager, b.id, today(), today()))!.money.loss).toBe(3000)
    expect(await money(other)).toEqual(zero)
    for (const role of ['waiter', 'cashier', 'courier', 'bar', 'kitchen'] as const) {
      expect(await salesReport(await member(b.id, role), b.id, today(), today())).toBeNull()
    }
    expect(await salesReport(other.owner, b.id, today(), today())).toBeNull()
  })
})
