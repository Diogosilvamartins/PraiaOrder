/**
 * Reversão da decisão de cobrança (T22 e T23, RF-24, RF-33, RF-45 e RNF-05 da SPEC
 * pagamentos-duplicados-mercado-pago).
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/db/client'
import { saveAccount } from '@/features/online-payment/account'
import { startPayment } from '@/features/online-payment/charges'
import { moneyAct } from '@/features/online-payment/resolve'
import { act } from '@/features/service/staff'
import { fakeMercadoPago } from '../fake-mercado-pago'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, root } from './helpers'

const REASON = 'Conferido de novo no extrato do banco'
const EVIDENCE = 'Extrato de hoje, linha das 16h'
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
const typed = { kind: 'card', parts: 1, cents: 4000, token: 'tok_teste_123', method: 'master', type: 'credit_card', document: { type: 'CPF', number: '12345678909' } }

/** Mesa com um pedido de R$ 40,00 e um cartão de `cents` cobrado sem resposta, já com o prazo vencido. */
async function lost(cents = 4000) {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = 0 where id = ${id}`
  const owner = await member(id, 'owner')
  const manager = await member(id, 'manager')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning id, qr_token`
  expect(await saveAccount(owner, id, tokens)).toBe('ok')
  const hash = randomUUID()
  await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
  await identifyCustomer(hash)
  await getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid,
    ${JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])}::jsonb, '')`)
  const [{ id: tabId }] = await root`select id from public.tabs where establishment_id = ${id}`
  mp.state.card = 'lost'
  await startPayment(hash, { ...typed, cents })
  mp.state.card = 'paid'
  const [{ id: chargeId }] = await root`select id from public.online_charges where establishment_id = ${id}`
  await root`update public.online_charges set created_at = created_at - interval '1 hour', expires_at = expires_at - interval '1 hour',
    state_at = state_at - interval '1 hour' where id = ${chargeId}`
  return { id, owner, manager, hash, tabId: tabId as string, chargeId: chargeId as string }
}
type Lost = Awaited<ReturnType<typeof lost>>

/** Decide a cobrança como o dono e devolve o id do registro da decisão. */
async function decide(p: Lost, decision: 'charged' | 'not_charged') {
  const [row] = await asUser(p.owner, sql`select public.resolve_charge(${p.chargeId}, ${decision}, ${REASON}, ${EVIDENCE},
    ${(await root`select private.charge_state(${p.chargeId}) as s`)[0].s as string}) as r`)
  expect(row.r).toBe('ok')
  return (await root`select id from public.money_actions where charge_id = ${p.chargeId} and action = ${`charge.${decision}`} order by created_at desc limit 1`)[0].id as string
}

const revert = async (user: string, action: string, why: string | null = REASON, evidence: string | null = EVIDENCE) =>
  (await asUser(user, sql`select public.revert_action(${action}, ${why}, ${evidence}) as r`))[0].r as string
const approve = (charge: string, origin = 'screen') => getDb().execute(sql`select private.move_charge(${charge}, 'approved', ${origin})`)
const charge = async (id: string) => (await root`select status, state, private.needs_decision(id) as marked from public.online_charges where id = ${id}`)[0]
const rows = async (tab: string) => Array.from(await root`select id, amount_cents, voided_at is null as valid, voided_by, charge_id from public.payments where tab_id = ${tab} order by created_at, id`)
const valid = async (tab: string) => (await rows(tab)).filter((r) => r.valid)
const money = async (id: string) => (await root`select total, paid, reserved, available, pending from private.tab_money(${id})`)[0]
const tabStatus = async (id: string) => (await root`select status from public.tabs where id = ${id}`)[0].status as string
const cash = (p: Lost, cents: number) => act(p.owner, { kind: 'pay', id: p.tabId, method: 'cash', cents, key: randomUUID() })
const openCash = async (p: Lost) => expect((await asUser(p.owner, sql`select public.open_cash(${p.id}, 0) as r`))[0].r).toBe('ok')
const moves = async (id: string) => Array.from(await root`select kind, cents from public.tab_debt_moves where tab_id = ${id} order by id`)

describe('quem reverte, o quê e com que texto', () => {
  let p: Lost
  let action: string
  beforeAll(async () => {
    p = await lost(1000)
    action = await decide(p, 'charged')
  })
  const untouched = async () => {
    expect(await charge(p.chargeId)).toMatchObject({ status: 'paid', state: 'approved' })
    expect(await valid(p.tabId)).toHaveLength(1)
  }

  it('só dono ou gerente da própria barraca; os outros recebem `forbidden`', async () => {
    const other = await lost()
    const others = [other.owner, other.manager]
    for (const role of STAFF) others.push(await member(p.id, role))
    for (const user of others) expect(await revert(user, action)).toBe('forbidden')
    expect(await revert(p.owner, randomUUID())).toBe('forbidden')
    expect(await errorCode(getDb().execute(sql`select public.revert_action(${action}, ${REASON}, ${EVIDENCE})`))).toBe('42501')
    await untouched()
  })

  it.each([['vazio', ''], ['curto', 'errado'], ['ausente', null], ['com CPF', 'CPF 123.456.789-09 confirmou']])(
    'motivo ou evidência %s é `bad`', async (_, text) => {
      expect(await revert(p.owner, action, text)).toBe('bad')
      expect(await revert(p.owner, action, REASON, text)).toBe('bad')
      await untouched()
    })

  it('o que não é decisão de cobrança é `bad`', async () => {
    const released = await lost()
    await asUser(released.owner, sql`select public.release_tab(${released.tabId}, ${REASON}, null)`)
    const [{ id }] = await root`select id from public.money_actions where tab_id = ${released.tabId}`
    expect(await revert(released.owner, id)).toBe('bad')
  })
})

describe('efeito da reversão', () => {
  it('"cobrado": anula o pagamento sem apagar, volta a reservar e devolve a cobrança à conciliação', async () => {
    const p = await lost(1000)
    // O gerente só anula recebimento de hoje, no caixa que ainda está aberto (K2).
    await openCash(p)
    const action = await decide(p, 'charged')
    const [paid] = await rows(p.tabId)
    expect(await revert(p.manager, action)).toBe('ok')
    expect(await rows(p.tabId)).toEqual([{ ...paid, valid: false, voided_by: p.manager }])
    expect(await charge(p.chargeId)).toEqual({ status: 'creating', state: 'uncertain', marked: true })
    expect(await money(p.tabId)).toEqual({ total: 4000, paid: 0, reserved: 1000, available: 3000, pending: 0 })
    expect((await asUser(p.owner, sql`select charge_id from public.payment_cases(${p.id})`))).toEqual([{ charge_id: p.chargeId }])
    expect((await asUser(p.owner, sql`select id from public.claim_now(${p.id}, ${p.chargeId})`))).toEqual([{ id: p.chargeId }])

    const history = await root`select action, reverts, actor_id, actor_role, reason, evidence, cents, values_before, values_after
      from public.money_actions where charge_id = ${p.chargeId} order by created_at`
    expect(history[0]).toMatchObject({ action: 'charge.charged', reverts: null })
    expect(history[1]).toMatchObject({ action: 'charge.reverted', reverts: action, actor_id: p.manager, actor_role: 'manager',
      reason: REASON, evidence: EVIDENCE, cents: 1000 })
    expect(history[1].values_before).toMatchObject({ paid: 1000, reserved: 0 })
    expect(history[1].values_after).toMatchObject({ paid: 0, reserved: 1000 })
    expect((await root`select origin, reason, to_state from public.charge_events where charge_id = ${p.chargeId} order by id desc limit 1`)[0])
      .toEqual({ origin: 'manual', reason: 'reverted', to_state: 'uncertain' })
  })

  it('crédito depois da reversão reativa a mesma linha: exatamente 1 pagamento válido', async () => {
    const p = await lost()
    const action = await decide(p, 'charged')
    const [paid] = await rows(p.tabId)
    expect(await revert(p.owner, action)).toBe('ok')
    await approve(p.chargeId)
    await approve(p.chargeId)
    expect(await rows(p.tabId)).toEqual([{ ...paid, valid: true, voided_by: null }])
    expect(await charge(p.chargeId)).toMatchObject({ status: 'paid', state: 'approved' })
  })

  it('"não cobrado": volta a reservar o valor', async () => {
    const p = await lost()
    const action = await decide(p, 'not_charged')
    expect(await revert(p.owner, action)).toBe('ok')
    expect(await charge(p.chargeId)).toEqual({ status: 'creating', state: 'uncertain', marked: true })
    expect(await money(p.tabId)).toMatchObject({ reserved: 4000, available: 0 })
  })

  it('valor já pago de outra forma deixa o disponível em zero', async () => {
    const p = await lost()
    const action = await decide(p, 'not_charged')
    // Parte em dinheiro, para a comanda continuar aberta.
    expect(await cash(p, 3000)).toBe('ok')
    expect(await revert(p.owner, action)).toBe('ok')
    expect(await money(p.tabId)).toEqual({ total: 4000, paid: 3000, reserved: 4000, available: 0, pending: 0 })
    expect(await valid(p.tabId)).toHaveLength(1)
  })

  it('reversão dupla é recusada, e a reversão não se reverte', async () => {
    const p = await lost()
    const action = await decide(p, 'charged')
    expect(await revert(p.owner, action)).toBe('ok')
    expect(await revert(p.owner, action)).toBe('stale')
    const [{ id }] = await root`select id from public.money_actions where reverts = ${action}`
    expect(await revert(p.owner, id)).toBe('bad')
    // A cobrança devolvida pode ser decidida e revertida de novo.
    const again = await decide(p, 'not_charged')
    expect(await revert(p.owner, again)).toBe('ok')
    expect(await revert(p.owner, action)).toBe('stale')
  })

  it.each(['screen', 'webhook', 'legacy'])('crédito confirmado pelo Mercado Pago (%s) não é reversível', async (origin) => {
    const p = await lost()
    const action = await decide(p, 'charged')
    await approve(p.chargeId, origin)
    expect(await revert(p.owner, action)).toBe('stale')
    expect(await valid(p.tabId)).toHaveLength(1)
  })

  it('crédito achado depois de "não cobrado" não é reversível', async () => {
    const p = await lost()
    const action = await decide(p, 'not_charged')
    await approve(p.chargeId)
    expect(await revert(p.owner, action)).toBe('stale')
    expect(await valid(p.tabId)).toHaveLength(1)
  })

  it('o servidor não reverte um crédito confirmado nem por `move_charge`', async () => {
    const p = await lost()
    await decide(p, 'charged')
    await approve(p.chargeId)
    const [row] = await getDb().execute(sql`select private.move_charge(${p.chargeId}, 'uncertain', 'manual', 'reverted') as r`)
    expect(row.r).toBe(false)
    expect(await valid(p.tabId)).toHaveLength(1)
  })
})

describe('limites de quem anula o recebimento (K2)', () => {
  it('sem caixa aberto no recebimento, ou com ele já fechado, o gerente não reverte "cobrado"; o dono reverte', async () => {
    const loose = await lost()
    const first = await decide(loose, 'charged')
    expect(await revert(loose.manager, first)).toBe('forbidden')
    expect(await valid(loose.tabId)).toHaveLength(1)

    const closed = await lost()
    await openCash(closed)
    const second = await decide(closed, 'charged')
    await root`update public.cash_sessions set closed_at = now(), closed_by = ${closed.owner}, expected_cents = 0, counted_cents = 0 where establishment_id = ${closed.id}`
    expect(await revert(closed.manager, second)).toBe('forbidden')
    expect(await revert(closed.owner, second)).toBe('ok')
    expect((await root`select count(*)::int as n from public.audit_log where establishment_id = ${closed.id} and action = 'payment.void_denied'`)[0].n).toBe(1)
  })

  it('o gerente reverte "não cobrado", que não anula recebimento', async () => {
    const p = await lost()
    const action = await decide(p, 'not_charged')
    expect(await revert(p.manager, action)).toBe('ok')
  })
})

describe('comanda fechada', () => {
  it('não reabre e ganha pendência; o cliente deixa de vê-la como paga', async () => {
    const p = await lost()
    const action = await decide(p, 'charged')
    expect(await tabStatus(p.tabId)).toBe('closed')
    expect(await revert(p.owner, action)).toBe('ok')
    expect(await tabStatus(p.tabId)).toBe('closed')
    expect(await money(p.tabId)).toEqual({ total: 4000, paid: 0, reserved: 4000, available: 0, pending: 4000 })
    expect(await moves(p.tabId)).toEqual([{ kind: 'reverted', cents: 4000 }])
    expect((await getDb().execute(sql`select private.session_paid(${p.hash}) as r`))[0].r).toBe(false)
    await approve(p.chargeId)
    expect(await money(p.tabId)).toMatchObject({ paid: 4000, pending: 0 })
    expect(await valid(p.tabId)).toHaveLength(1)
    expect(await moves(p.tabId)).toEqual([{ kind: 'reverted', cents: 4000 }, { kind: 'payment', cents: -4000 }])
  })

  it('em comanda liberada, a pendência que já existe volta a subir, sem segunda pendência', async () => {
    const p = await lost()
    await asUser(p.owner, sql`select public.release_tab(${p.tabId}, ${REASON}, null)`)
    const action = await decide(p, 'charged')
    expect(await money(p.tabId)).toMatchObject({ pending: 0 })
    expect(await revert(p.owner, action)).toBe('ok')
    expect(await money(p.tabId)).toMatchObject({ pending: 4000, reserved: 4000 })
    expect(await moves(p.tabId)).toEqual([
      { kind: 'released', cents: 4000 }, { kind: 'payment', cents: -4000 }, { kind: 'payment_voided', cents: 4000 }])
    expect((await root`select count(*)::int as n from public.tab_debts where tab_id = ${p.tabId}`)[0].n).toBe(1)
  })

  it('"não cobrado" com a comanda já paga de outra forma não cria pendência nem cobra de novo', async () => {
    const p = await lost()
    const action = await decide(p, 'not_charged')
    expect(await cash(p, 4000)).toBe('closed')
    expect(await revert(p.owner, action)).toBe('ok')
    expect(await tabStatus(p.tabId)).toBe('closed')
    expect(await money(p.tabId)).toEqual({ total: 4000, paid: 4000, reserved: 4000, available: 0, pending: 0 })
    expect((await root`select count(*)::int as n from public.tab_debts where tab_id = ${p.tabId}`)[0].n).toBe(0)
  })
})

describe('ação `revert`', () => {
  const run = (user: string, p: Lost, body: object) => moneyAct(user, p.id, { kind: 'revert', reason: REASON, evidence: EVIDENCE, ...body })

  it('dono reverte; outros papéis, texto vazio e corpo sem evidência são recusados', async () => {
    const p = await lost()
    const id = await decide(p, 'not_charged')
    for (const role of STAFF) expect(await run(await member(p.id, role), p, { id })).toEqual({ result: 'forbidden' })
    expect(await run(p.owner, p, { id, reason: '' })).toEqual({ result: 'bad' })
    expect(await run(p.owner, p, { id, evidence: '' })).toEqual({ result: 'bad' })
    expect(await run(p.owner, p, { id, evidence: undefined })).toEqual({ result: 'bad' })
    expect(await run(p.owner, p, { id, decision: 'charged' })).toEqual({ result: 'bad' })
    expect(await run(p.owner, p, { id })).toEqual({ result: 'ok' })
    expect(await run(p.owner, p, { id })).toEqual({ result: 'stale' })
  })

  it('concorrente ao crédito: termina com exatamente 1 pagamento válido', async () => {
    for (let i = 0; i < 5; i++) {
      const p = await lost()
      const id = await decide(p, 'charged')
      const [answer] = await Promise.all([run(p.owner, p, { id }), approve(p.chargeId)])
      // Crédito primeiro: a decisão foi confirmada. Reversão primeiro: o crédito reativa o mesmo pagamento.
      expect(['ok', 'stale']).toContain(answer.result)
      expect(await valid(p.tabId)).toHaveLength(1)
      expect(await rows(p.tabId)).toHaveLength(1)
      expect(await charge(p.chargeId)).toMatchObject({ status: 'paid', state: 'approved' })
    }
  })

  it('duas reversões simultâneas deixam uma', async () => {
    const p = await lost()
    const id = await decide(p, 'not_charged')
    const answers = await Promise.all([run(p.owner, p, { id }), run(p.manager, p, { id })])
    expect(answers.map((a) => a.result).sort()).toEqual(['ok', 'stale'])
    expect((await root`select count(*)::int as n from public.money_actions where reverts = ${id}`)[0].n).toBe(1)
  })
})
