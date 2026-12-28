/**
 * Excedente e destinação autorizada (T42 e T43, RF-24, RF-30, RF-31, RF-32, RF-36, RF-45, UI-04, RNF-01,
 * RNF-05 e CT-06 da SPEC pagamentos-duplicados-mercado-pago).
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/db/client'
import { saveAccount } from '@/features/online-payment/account'
import { startPayment } from '@/features/online-payment/charges'
import { listWatch, moneyAct } from '@/features/online-payment/resolve'
import { orderBoard } from '@/features/orders/list'
import { act } from '@/features/service/staff'
import { fakeMercadoPago } from '../fake-mercado-pago'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, root } from './helpers'

const REASON = 'Cliente pagou duas vezes a conta'
const EVIDENCE = 'Extrato de hoje, linha das 14h'
const CONSENT = 'Falou no balcão que deixa para a equipe'
/** Quem é da equipe e não resolve excedente. */
const STAFF = ['waiter', 'cashier', 'courier', 'bar', 'kitchen'] as const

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
async function place({ prices = [2500, 1500], percent = 0 } = {}) {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = ${percent} where id = ${id}`
  const owner = await member(id, 'owner')
  const manager = await member(id, 'manager')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning qr_token`
  expect(await saveAccount(owner, id, tokens)).toBe('ok')
  const hash = randomUUID()
  await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
  await identifyCustomer(hash)
  const products: string[] = []
  const order = async (cents: number) => {
    const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents)
      values (${id}, ${category.id}, ${`Item ${products.length}`}, ${cents}) returning id`
    products.push(product.id)
    await getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid,
      ${JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])}::jsonb, '')`)
    const [row] = await root`select o.id from public.orders o join public.order_items i on i.order_id = o.id
      where o.establishment_id = ${id} and i.product_name = ${`Item ${products.length - 1}`}`
    return row.id as string
  }
  const orders: string[] = []
  for (const cents of prices) orders.push(await order(cents))
  const [{ id: tabId }] = await root`select id from public.tabs where establishment_id = ${id}`
  return { id, owner, manager, hash, orders, order, tabId: tabId as string }
}
type Place = Awaited<ReturnType<typeof place>>

const openCash = async (p: Place) => {
  expect((await asUser(p.owner, sql`select public.open_cash(${p.id}, 0) as r`))[0].r).toBe('ok')
}
const closeCash = (p: Place) => root`update public.cash_sessions set closed_at = now(), expected_cents = 0, counted_cents = 0
  where establishment_id = ${p.id} and closed_at is null`
const pay = (p: Place, cents: number, method = 'cash') =>
  act(p.owner, { kind: 'pay', id: p.tabId, method, cents, key: randomUUID() })
const cancel = async (p: Place, order: string, user = p.owner) =>
  (await asUser(user, sql`select public.cancel_order(${order}, ${REASON}) as r`))[0].r as string

/** Cartão sem resposta: a cobrança fica sem resultado até alguém movê-la. */
async function lostCard(p: Place, cents = 4000) {
  mp.state.card = 'lost'
  await startPayment(p.hash, { kind: 'card', parts: 1, cents, token: 'tok_teste_123', method: 'master', type: 'credit_card', document: { type: 'CPF', number: '12345678909' } })
  mp.state.card = 'paid'
  const [{ id }] = await root`select id from public.online_charges where establishment_id = ${p.id} order by created_at desc limit 1`
  return id as string
}
const approve = (charge: string) => getDb().execute(sql`select private.move_charge(${charge}, 'approved', 'screen')`)

/** Comanda de R$ 40,00 paga em dinheiro, com o pedido de R$ 15,00 cancelado depois: 1 recebimento e R$ 15,00 a mais. */
async function over({ cash = true } = {}) {
  const p = await place()
  if (cash) await openCash(p)
  expect(await pay(p, 4000)).toBe('closed')
  expect(await cancel(p, p.orders[1])).toBe('ok')
  const [{ id: excessId }] = await root`select id from public.tab_excess where tab_id = ${p.tabId} and status = 'open'`
  return { ...p, excessId: excessId as string }
}

type Outcome = {
  outcome?: string | null; cents?: number | null; method?: string | null; date?: string | null; destination?: string | null
  consent?: string | null; why?: string | null; evidence?: string | null; key?: string | null
}
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())
const resolve = async (user: string, excess: string, {
  outcome = 'returned', cents = 1500, method = 'cash', date = today(), destination = null, consent = null,
  why = REASON, evidence = EVIDENCE, key = randomUUID(),
}: Outcome = {}) => (await asUser(user, sql`select public.resolve_excess(${excess}, ${outcome}, ${cents}::integer, ${method},
  ${date}::date, ${destination}, ${consent}, ${why}, ${evidence}, ${key}) as r`))[0].r as string
const destine = (user: string, excess: string, more: Outcome = {}) =>
  resolve(user, excess, { outcome: 'destined', method: null, destination: 'Gorjeta da equipe', consent: CONSENT, ...more })

const excesses = async (tab: string) => Array.from(await root`select origin, status, cents from public.tab_excess
  where tab_id = ${tab} order by created_at, id`).map((e) => [e.origin, e.status, e.cents])
const moves = async (tab: string) => Array.from(await root`select kind, cents from public.tab_excess_moves
  where tab_id = ${tab} order by id`).map((m) => [m.kind, m.cents])
const returns = async (tab: string) => Array.from(await root`select * from public.payment_returns where tab_id = ${tab} order by created_at`)
const totals = async (tab: string) => ({ ...(await root`select subtotal, service, total, paid from private.tab_totals(${tab})`)[0] })
const money = async (tab: string) => ({ ...(await root`select total, paid, refunded, available, pending, excess from private.tab_money(${tab})`)[0] })
const actions = async (tab: string) => Array.from(await root`select * from public.money_actions
  where tab_id = ${tab} and action like 'excess.%' order by created_at`)

describe('registro do excedente', () => {
  it('R$ 40,00 em dinheiro e o cartão confirmado depois: excedente de R$ 40,00, 1 vez só', async () => {
    const p = await place({ prices: [4000] })
    const charge = await lostCard(p)
    expect(await pay(p, 4000)).toBe('closed')
    expect(await excesses(p.tabId)).toEqual([])
    await approve(charge)
    await approve(charge)
    expect(await excesses(p.tabId)).toEqual([['overpaid', 'open', 4000]])
    expect(await money(p.tabId)).toMatchObject({ total: 4000, paid: 8000, excess: 4000, pending: 0 })
    const listed = await listWatch(p.owner, p.id)
    expect(listed.excess).toEqual([expect.objectContaining({ tabId: p.tabId, spot: 'Mesa 1 (Areia)', cents: 4000, origin: 'overpaid', ownerOnly: true })])
    // O que virou excedente sai da lista antiga.
    expect(listed.over).toEqual([])
    const feed = (await asUser(p.manager, sql`select public.staff_feed(${p.id}) as r`))[0].r as { alerts: string[] }
    expect(feed.alerts).toContain(`excedente:${listed.excess[0].id}`)
    const waiter = await member(p.id, 'waiter')
    expect(((await asUser(waiter, sql`select public.staff_feed(${p.id}) as r`))[0].r as { alerts: string[] }).alerts
      .filter((a) => a.startsWith('excedente:'))).toEqual([])
  })

  it('cancelar R$ 15,00 com o cartão em análise é aceito, e a aprovação gera R$ 15,00', async () => {
    const p = await place()
    const charge = await lostCard(p)
    expect(await cancel(p, p.orders[1])).toBe('ok')
    expect(await money(p.tabId)).toMatchObject({ total: 2500, paid: 0, available: 0, excess: 0 })
    expect(await excesses(p.tabId)).toEqual([])
    await approve(charge)
    expect(await excesses(p.tabId)).toEqual([['overpaid', 'open', 1500]])
  })

  it('o excedente não entra no total nem na taxa de serviço', async () => {
    const p = await place({ percent: 10 })
    expect(await pay(p, 4400)).toBe('closed')
    expect(await cancel(p, p.orders[1])).toBe('ok')
    expect(await totals(p.tabId)).toEqual({ subtotal: 2500, service: 250, total: 2750, paid: 4400 })
    expect(await excesses(p.tabId)).toEqual([['overpaid', 'open', 1650]])
  })

  it('tirar a taxa de quem já pagou mais que o novo total continua recusado, sem deixar registro', async () => {
    const p = await place({ percent: 10 })
    expect(await pay(p, 4200)).toBe('ok')
    expect((await asUser(p.owner, sql`select public.set_tab_service(${p.tabId}, true) as r`))[0].r).toBe('bad')
    expect(await excesses(p.tabId)).toEqual([])
    expect(await moves(p.tabId)).toEqual([])
  })

  it('consumo novo na comanda aberta reduz e depois extingue o excedente, com histórico', async () => {
    const p = await place()
    expect(await pay(p, 3000)).toBe('ok')
    expect(await cancel(p, p.orders[0])).toBe('ok')
    expect(await excesses(p.tabId)).toEqual([['overpaid', 'open', 1500]])
    await p.order(1000)
    expect(await excesses(p.tabId)).toEqual([['overpaid', 'open', 500]])
    await p.order(900)
    expect(await excesses(p.tabId)).toEqual([['overpaid', 'extinct', 0]])
    expect(await moves(p.tabId)).toEqual([['opened', 1500], ['changed', -1000], ['extinct', -500]])
  })

  it('cada segunda ordem aprovada ganha o próprio excedente, sem mudar o pago', async () => {
    const p = await place({ prices: [4000] })
    const charge = await lostCard(p)
    const orders = JSON.stringify([1, 2, 3].map((n) => ({ id: `ORD-${n}-${charge}`, state: 'approved' })))
    await getDb().execute(sql`select private.charge_found(${charge}, ${orders}::jsonb)`)
    await getDb().execute(sql`select private.charge_found(${charge}, ${orders}::jsonb)`)
    expect(await excesses(p.tabId)).toEqual([['duplicate_order', 'open', 4000], ['duplicate_order', 'open', 4000]])
    expect(await totals(p.tabId)).toMatchObject({ total: 4000, paid: 4000 })
    const [first] = (await listWatch(p.owner, p.id)).excess
    expect(first).toMatchObject({ origin: 'duplicate_order', ownerOnly: true })
    // Não há recebimento registrado para a segunda ordem: o vínculo é do dono.
    expect(await resolve(p.manager, first.id, { cents: 4000, method: 'mercado_pago' })).toBe('forbidden')
    expect(await resolve(p.owner, first.id, { cents: 4000, method: 'mercado_pago' })).toBe('ok')
    expect(await totals(p.tabId)).toMatchObject({ total: 4000, paid: 4000 })
    expect(await excesses(p.tabId)).toEqual(expect.arrayContaining([['duplicate_order', 'returned', 0], ['duplicate_order', 'open', 4000]]))
  })
})

describe('devolução registrada à mão', () => {
  it('parcial mantém o restante aberto, e a mesma chave não devolve 2 vezes', async () => {
    const p = await over()
    const key = randomUUID()
    expect(await resolve(p.manager, p.excessId, { cents: 500, key })).toBe('ok')
    expect(await resolve(p.manager, p.excessId, { cents: 500, key })).toBe('ok')
    expect(await excesses(p.tabId)).toEqual([['overpaid', 'open', 1000]])
    expect(await totals(p.tabId)).toMatchObject({ total: 2500, paid: 3500 })
    expect(await money(p.tabId)).toMatchObject({ paid: 4000, refunded: 500, excess: 1000, pending: 0, available: 0 })
    const [made, ...rest] = await returns(p.tabId)
    expect(rest).toEqual([])
    expect(made).toMatchObject({ cents: 500, method: 'cash', evidence: EVIDENCE, reason: REASON, created_by: p.manager })
    expect(made.payment_id).not.toBeNull()
    expect(made.cash_session_id).not.toBeNull()
    const [action] = await actions(p.tabId)
    expect(action).toMatchObject({ action: 'excess.returned', actor_id: p.manager, actor_role: 'manager', reason: REASON, evidence: EVIDENCE, cents: 500 })
    expect(action.values_before).toMatchObject({ refunded: 0, excess: 1500 })
    expect(action.values_after).toMatchObject({ refunded: 500, excess: 1000 })
    expect(await resolve(p.manager, p.excessId, { cents: 1000 })).toBe('ok')
    expect(await excesses(p.tabId)).toEqual([['overpaid', 'returned', 0]])
    expect(await resolve(p.owner, p.excessId, { cents: 1 })).toBe('stale')
    expect((await listWatch(p.owner, p.id)).excess).toEqual([])
  })

  it.each([
    ['sem valor', { cents: null }], ['valor zero', { cents: 0 }], ['acima do excedente', { cents: 1501 }],
    ['sem meio', { method: null }], ['meio desconhecido', { method: 'cheque' }], ['sem data', { date: null }],
    ['data no futuro', { date: '2999-01-01' }], ['sem evidência', { evidence: null }], ['sem justificativa', { why: null }],
    ['desfecho desconhecido', { outcome: 'retido' }], ['sem desfecho', { outcome: null }], ['sem chave', { key: null }],
  ])('%s é `bad` e nada é gravado', async (_, bad) => {
    const p = await over()
    expect(await resolve(p.owner, p.excessId, bad)).toBe('bad')
    expect(await excesses(p.tabId)).toEqual([['overpaid', 'open', 1500]])
    expect(await returns(p.tabId)).toEqual([])
  })

  it('o recebimento que tem devolução não se desfaz', async () => {
    const p = await place()
    expect(await pay(p, 4000)).toBe('closed')
    expect(await cancel(p, p.orders[1])).toBe('ok')
    const [{ id: excessId }] = await root`select id from public.tab_excess where tab_id = ${p.tabId}`
    expect(await resolve(p.owner, excessId, { cents: 1500 })).toBe('ok')
    expect((await asUser(p.owner, sql`select public.reopen_tab(${p.tabId}) as r`))[0].r).toBe('ok')
    const [{ id: paymentId }] = await root`select id from public.payments where tab_id = ${p.tabId}`
    expect((await asUser(p.owner, sql`select public.void_payment(${paymentId}, ${REASON}) as r`))[0].r).toBe('stale')
    expect(await totals(p.tabId)).toMatchObject({ total: 2500, paid: 2500 })
  })
})

describe('limites de K2 na devolução', () => {
  it('no dia e com o caixa original aberto, o gerente registra', async () => {
    const p = await over()
    expect((await listWatch(p.manager, p.id)).excess[0]).toMatchObject({ ownerOnly: false })
    expect(await resolve(p.manager, p.excessId)).toBe('ok')
  })

  it('depois de fechar o caixa original, só o dono, mesmo com outro caixa aberto', async () => {
    const p = await over()
    await closeCash(p)
    await openCash(p)
    expect((await listWatch(p.manager, p.id)).excess[0]).toMatchObject({ ownerOnly: true })
    expect(await resolve(p.manager, p.excessId)).toBe('forbidden')
    expect(await returns(p.tabId)).toEqual([])
    const [denied] = await root`select details from public.audit_log where establishment_id = ${p.id} and action = 'excess.return_denied'`
    expect(denied.details).toMatchObject({ result: 'forbidden', cents: 1500, role: 'manager' })
    expect(await resolve(p.owner, p.excessId)).toBe('ok')
  })

  it('recebimento de outro dia é do dono, qualquer que seja a data informada', async () => {
    const p = await over()
    await root`update public.payments set created_at = now() - interval '1 day' where tab_id = ${p.tabId}`
    expect(await resolve(p.manager, p.excessId, { date: today() })).toBe('forbidden')
    expect(await resolve(p.manager, p.excessId, { date: '2020-01-01' })).toBe('forbidden')
    expect(await resolve(p.owner, p.excessId, { date: '2020-01-01' })).toBe('ok')
  })

  it('sem vínculo com um caixa, só o dono', async () => {
    const p = await over({ cash: false })
    expect(await resolve(p.manager, p.excessId)).toBe('forbidden')
    expect(await resolve(p.owner, p.excessId)).toBe('ok')
  })

  it('com 2 recebimentos o vínculo é ambíguo, e só o dono registra', async () => {
    const p = await place()
    await openCash(p)
    expect(await pay(p, 2500)).toBe('ok')
    expect(await pay(p, 1500, 'pix')).toBe('closed')
    expect(await cancel(p, p.orders[1])).toBe('ok')
    const [item] = (await listWatch(p.manager, p.id)).excess
    expect(item).toMatchObject({ cents: 1500, ownerOnly: true })
    expect(await resolve(p.manager, item.id)).toBe('forbidden')
    expect(await resolve(p.owner, item.id)).toBe('ok')
    expect((await returns(p.tabId))[0].payment_id).toBeNull()
  })
})

describe('destinação autorizada pelo cliente', () => {
  it.each([
    ['sem destinação', { destination: null }], ['sem a forma da autorização', { consent: null }],
    ['autorização vazia', { consent: '' }], ['sem a data', { date: null }], ['sem evidência', { evidence: null }],
  ])('%s é `bad`: o valor continua aberto', async (_, bad) => {
    const p = await over()
    expect(await destine(p.owner, p.excessId, bad)).toBe('bad')
    expect(await excesses(p.tabId)).toEqual([['overpaid', 'open', 1500]])
  })

  it('vale só para o valor descrito, sem devolução e sem pagar consumo novo', async () => {
    const p = await over()
    await closeCash(p)
    // Destinar não é devolver: os limites de dia e caixa não se aplicam.
    expect(await destine(p.manager, p.excessId, { cents: 500 })).toBe('ok')
    expect(await excesses(p.tabId)).toEqual([['overpaid', 'open', 1000]])
    expect(await totals(p.tabId)).toMatchObject({ total: 2500, paid: 3500 })
    expect(await returns(p.tabId)).toEqual([])
    expect(await destine(p.manager, p.excessId, { cents: 1000 })).toBe('ok')
    expect(await excesses(p.tabId)).toEqual([['overpaid', 'destined', 0]])
    expect(await totals(p.tabId)).toMatchObject({ total: 2500, paid: 2500 })
    const [move] = await root`select destination, consent, happened_on::text as happened_on, evidence from public.tab_excess_moves
      where tab_id = ${p.tabId} and kind = 'destined' order by id limit 1`
    expect(move).toEqual({ destination: 'Gorjeta da equipe', consent: CONSENT, happened_on: today(), evidence: EVIDENCE })
    expect((await actions(p.tabId)).map((a) => [a.action, a.cents])).toEqual([['excess.destined', 500], ['excess.destined', 1000]])
  })

  it('o histórico não é alterado nem apagado', async () => {
    const p = await over()
    expect(await resolve(p.owner, p.excessId, { cents: 500 })).toBe('ok')
    await expect(root`update public.tab_excess_moves set cents = 1 where tab_id = ${p.tabId}`).rejects.toThrow()
    await expect(root`delete from public.payment_returns where tab_id = ${p.tabId}`).rejects.toThrow()
  })
})

describe('recusas do banco', () => {
  it('só dono ou gerente da própria barraca; a aplicação sem usuário não executa', async () => {
    const p = await over()
    const other = await place()
    const users = [other.owner, other.manager]
    for (const role of STAFF) users.push(await member(p.id, role))
    for (const user of users) {
      expect(await resolve(user, p.excessId)).toBe('forbidden')
      expect(await destine(user, p.excessId)).toBe('forbidden')
    }
    expect(await resolve(p.owner, randomUUID())).toBe('forbidden')
    expect((await listWatch(other.owner, p.id)).excess).toEqual([])
    expect(await errorCode(getDb().execute(sql`select public.resolve_excess(${p.excessId}, 'returned', 1, 'cash',
      current_date, null, null, ${REASON}, ${EVIDENCE}, ${randomUUID()})`))).toBe('42501')
    expect(await excesses(p.tabId)).toEqual([['overpaid', 'open', 1500]])
  })

  it('as funções internas não são da aplicação', async () => {
    const p = await over()
    for (const query of [sql`select private.sync_excess(${p.tabId})`, sql`select private.adopt_excess(${p.id})`]) {
      expect(await errorCode(asUser(p.owner, query))).toBe('42501')
    }
  })
})

describe('ação `resolve-excess`', () => {
  const returned = (id: string) => ({ kind: 'resolve-excess', id, outcome: 'returned', cents: 1500, method: 'cash', date: today(),
    reason: REASON, evidence: EVIDENCE, key: randomUUID() })
  const destined = (id: string) => ({ kind: 'resolve-excess', id, outcome: 'destined', cents: 1500, destination: 'Gorjeta da equipe',
    consent: CONSENT, date: today(), reason: REASON, evidence: EVIDENCE, key: randomUUID() })

  it.each([['devolvido', returned], ['destinado', destined]])('%s: o gerente da barraca registra', async (_, body) => {
    const p = await over()
    expect(await moneyAct(p.manager, p.id, body(p.excessId))).toEqual({ result: 'ok' })
    expect(await actions(p.tabId)).toHaveLength(1)
  })

  it('outros papéis, outra barraca e barraca trocada são `forbidden`', async () => {
    const p = await over()
    const other = await place()
    const users = [other.owner, other.manager]
    for (const role of STAFF) users.push(await member(p.id, role))
    for (const user of users) {
      for (const body of [returned(p.excessId), destined(p.excessId)]) expect((await moneyAct(user, p.id, body)).result).toBe('forbidden')
    }
    // O dono de outra barraca não alcança o excedente passando a própria.
    expect((await moneyAct(other.owner, other.id, returned(p.excessId))).result).toBe('forbidden')
    expect(await excesses(p.tabId)).toEqual([['overpaid', 'open', 1500]])
  })

  it.each([
    ['sem desfecho', { outcome: undefined }], ['desfecho de retenção', { outcome: 'retained' }], ['sem valor', { cents: undefined }],
    ['valor quebrado', { cents: 10.5 }], ['sem data', { date: undefined }], ['data fora do formato', { date: '27/12/2026' }],
    ['data que não existe', { date: '2026-02-30' }], ['sem meio', { method: undefined }], ['sem evidência', { evidence: undefined }],
    ['sem justificativa', { reason: undefined }], ['sem chave', { key: undefined }], ['campo a mais', { payment: randomUUID() }],
  ])('devolução %s é `bad`', async (_, change) => {
    const p = await over()
    expect((await moneyAct(p.owner, p.id, { ...returned(p.excessId), ...change })).result).toBe('bad')
    expect(await excesses(p.tabId)).toEqual([['overpaid', 'open', 1500]])
  })

  it.each([['destinação', { destination: undefined }], ['forma da autorização', { consent: undefined }]])(
    'destinado sem a %s é `bad`: nada vem sugerido', async (_, change) => {
      const p = await over()
      expect((await moneyAct(p.owner, p.id, { ...destined(p.excessId), ...change })).result).toBe('bad')
      expect(await excesses(p.tabId)).toEqual([['overpaid', 'open', 1500]])
    })

  it('fora de K2 o gerente é recusado e a lista avisa que é do dono', async () => {
    const p = await over()
    await closeCash(p)
    expect((await listWatch(p.manager, p.id)).excess[0].ownerOnly).toBe(true)
    expect((await moneyAct(p.manager, p.id, returned(p.excessId))).result).toBe('forbidden')
    expect((await moneyAct(p.owner, p.id, returned(p.excessId))).result).toBe('ok')
  })
})

describe('aviso antes de cancelar', () => {
  const flagged = async (p: Place, user: string) => (await orderBoard(user, p.id)).map((o) => o.moneyAtRisk)

  it('marca o pedido de comanda paga ou com cobrança não resolvida, só para dono e gerente', async () => {
    const p = await place({ prices: [4000] })
    expect(await flagged(p, p.owner)).toEqual([false])
    await lostCard(p)
    expect(await flagged(p, p.manager)).toEqual([true])
    expect(await flagged(p, await member(p.id, 'waiter'))).toEqual([false])
    const paid = await place()
    expect(await pay(paid, 100)).toBe('ok')
    expect(await flagged(paid, paid.owner)).toEqual([true, true])
  })
})

describe('concorrência', () => {
  it('cancelamento contra pagamento, 100 vezes: 0 deadlocks e o excedente certo', async () => {
    const p = await place()
    for (let i = 0; i < 100; i++) {
      // Comanda nova a cada vez, montada direto: o cardápio limita quantos pedidos uma sessão deixa em aberto.
      const [{ id: tabId }] = await root`insert into public.tabs (establishment_id, spot_name, service_waived)
        values (${p.id}, ${`Balcão ${i}`}, true) returning id`
      const sold = async (cents: number) => (await root`insert into public.orders (establishment_id, idempotency_key, number, spot_name, total_cents, tab_id)
        values (${p.id}, ${randomUUID()}, ${1000 + i}, 'Balcão', ${cents}, ${tabId}) returning id`)[0].id as string
      await sold(2500)
      const dropped = await sold(1500)
      const results = await Promise.all([
        cancel(p, dropped),
        act(p.owner, { kind: 'pay', id: tabId, method: 'cash', cents: 4000, key: randomUUID() }),
      ])
      // Quem chega depois vê a comanda já mudada: o pagamento de R$ 40,00 não cabe, ou sobra R$ 15,00.
      expect(results[0]).toBe('ok')
      expect(['closed', 'bad']).toContain(results[1])
      expect(await excesses(tabId)).toEqual(results[1] === 'closed' ? [['overpaid', 'open', 1500]] : [])
    }
  }, 180_000)
})
