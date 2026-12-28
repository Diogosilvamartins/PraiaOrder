/**
 * Pendência financeira e liberação da mesa (T21, T23 e T24, RF-24, RF-27, RF-28, RF-45 e RNF-05 da SPEC
 * pagamentos-duplicados-mercado-pago).
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/db/client'
import { saveAccount } from '@/features/online-payment/account'
import { startPayment } from '@/features/online-payment/charges'
import { listWatch, moneyAct } from '@/features/online-payment/resolve'
import { act, listTabs } from '@/features/service/staff'
import { fakeMercadoPago } from '../fake-mercado-pago'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, root } from './helpers'

const REASON = 'Cliente saiu com o pagamento em análise'
const EVIDENCE = 'Extrato de hoje, linha das 14h'
/** Quem é da equipe e não libera mesa com pendência. */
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
const server = async (query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r

/** Mesa com um pedido de R$ 40,00, taxa de serviço de 10% zerada e conta conectada. */
async function place(percent = 0) {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = ${percent} where id = ${id}`
  const owner = await member(id, 'owner')
  const manager = await member(id, 'manager')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning id, qr_token`
  expect(await saveAccount(owner, id, tokens)).toBe('ok')
  const sit = async () => {
    const hash = randomUUID()
    await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
    await identifyCustomer(hash)
    return hash
  }
  const order = (hash: string) => server(sql`select private.place_order(${hash}, ${randomUUID()}::uuid,
    ${JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])}::jsonb, '') as r`)
  const hash = await sit()
  await order(hash)
  const [{ id: tabId }] = await root`select id from public.tabs where establishment_id = ${id}`
  return { id, owner, manager, hash, tabId: tabId as string, spot: spot.id as string, sit, order }
}

/** Mesa com um cartão cobrado sem resposta: `cents` fica reservado. */
async function reserved(cents = 4000, percent = 0) {
  const p = await place(percent)
  mp.state.card = 'lost'
  await startPayment(p.hash, { ...typed, cents })
  mp.state.card = 'paid'
  const [{ id }] = await root`select id from public.online_charges where establishment_id = ${p.id}`
  return { ...p, chargeId: id as string }
}

const release = async (user: string, tab: string, why: string | null = REASON, evidence: string | null = null) =>
  (await asUser(user, sql`select public.release_tab(${tab}, ${why}, ${evidence}) as r`))[0].r as string
const approve = (charge: string) => getDb().execute(sql`select private.move_charge(${charge}, 'approved', 'screen')`)
const tab = async (id: string) => (await root`select status, service_percent, closed_by from public.tabs where id = ${id}`)[0]
const money = async (id: string) => (await root`select total, paid, reserved, available, pending from private.tab_money(${id})`)[0]
const payments = async (id: string) => Array.from(await root`select amount_cents from public.payments where tab_id = ${id} and voided_at is null`)
const moves = async (id: string) => Array.from(await root`select kind, cents from public.tab_debt_moves where tab_id = ${id} order by id`)
const debts = async (id: string) => Array.from(await root`select * from public.tab_debts where tab_id = ${id}`)
const spotHold = async (id: string) => (await root`select hold from public.spots where id = ${id}`)[0].hold as string | null

describe('liberar a mesa com pendência', () => {
  it('só dono ou gerente da própria barraca; os outros recebem `forbidden`', async () => {
    const p = await reserved()
    const other = await place()
    const others = [other.owner, other.manager]
    for (const role of STAFF) others.push(await member(p.id, role))
    for (const user of others) expect(await release(user, p.tabId)).toBe('forbidden')
    expect(await release(p.owner, randomUUID())).toBe('forbidden')
    expect(await errorCode(getDb().execute(sql`select public.release_tab(${p.tabId}, ${REASON}, null)`))).toBe('42501')
    expect((await tab(p.tabId)).status).toBe('open')
    expect(await debts(p.tabId)).toEqual([])
  })

  it.each([['vazia', ''], ['curta', 'saiu'], ['ausente', null], ['com cartão', 'Cartão 4111 1111 1111 1111 cobrado']])(
    'justificativa %s é `bad`', async (_, why) => {
      const p = await reserved()
      expect(await release(p.owner, p.tabId, why)).toBe('bad')
      expect((await tab(p.tabId)).status).toBe('open')
    })

  it('evidência informada segue o mesmo formato da justificativa', async () => {
    const p = await reserved()
    expect(await release(p.owner, p.tabId, REASON, 'curta')).toBe('bad')
    expect(await release(p.owner, p.tabId, REASON, EVIDENCE)).toBe('ok')
    expect((await root`select evidence from public.money_actions where tab_id = ${p.tabId}`)[0].evidence).toBe(EVIDENCE)
  })

  it('é recusada com valor disponível e sem cobrança não resolvida', async () => {
    const partial = await reserved(1000)
    expect(await release(partial.owner, partial.tabId)).toBe('stale')
    const none = await place()
    expect(await release(none.owner, none.tabId)).toBe('stale')
    for (const p of [partial, none]) {
      expect((await tab(p.tabId)).status).toBe('open')
      expect(await debts(p.tabId)).toEqual([])
    }
  })

  it('encerra a comanda, congela a taxa, deixa a mesa livre e registra "sem evidência"', async () => {
    const p = await reserved(4400, 10)
    const items = () => root`select product_name, quantity, unit_price_cents, progress from public.order_items i
      join public.orders o on o.id = i.order_id where o.tab_id = ${p.tabId}`
    const before = Array.from(await items())
    expect(await release(p.manager, p.tabId)).toBe('ok')
    expect(await tab(p.tabId)).toMatchObject({ status: 'closed', service_percent: 10, closed_by: p.manager })
    expect(await spotHold(p.spot)).toBeNull()
    expect((await root`select count(*)::int as n from public.customer_sessions where spot_id = ${p.spot} and expires_at > now()`)[0].n).toBe(0)
    // Nada de consumo muda, e a cobrança segue reservada e em conciliação.
    expect(Array.from(await items())).toEqual(before)
    expect(await money(p.tabId)).toEqual({ total: 4400, paid: 0, reserved: 4400, available: 0, pending: 4400 })
    expect(await moves(p.tabId)).toEqual([{ kind: 'released', cents: 4400 }])
    const [opening] = await root`select actor_id, actor_role, reason, evidence, charge_ids, created_at from public.tab_debt_moves where tab_id = ${p.tabId}`
    expect(opening).toMatchObject({ actor_id: p.manager, actor_role: 'manager', reason: REASON, evidence: null, charge_ids: [p.chargeId] })
    expect(opening.created_at).toBeInstanceOf(Date)
    const [action, ...rest] = await root`select * from public.money_actions where tab_id = ${p.tabId}`
    expect(rest).toEqual([])
    expect(action).toMatchObject({ action: 'tab.release', actor_id: p.manager, actor_role: 'manager', reason: REASON, evidence: null, cents: 4400, charge_id: null })
    expect(action.values_before).toMatchObject({ pending: 0, reserved: 4400 })
    expect(action.values_after).toMatchObject({ pending: 4400, reserved: 4400 })
    expect(await release(p.owner, p.tabId)).toBe('stale')
  })

  it('comanda liberada não é tratada como conta paga pelo cliente', async () => {
    const p = await reserved()
    expect(await release(p.owner, p.tabId)).toBe('ok')
    expect(await server(sql`select private.session_paid(${p.hash}) as r`)).toBe(false)
    expect(await server(sql`select private.session_receipt(${p.hash}) as r`)).toBeNull()
  })

  it('a próxima ocupação não leva nada da anterior, e a sessão antiga não alcança a comanda nova', async () => {
    const p = await reserved()
    expect(await release(p.owner, p.tabId)).toBe('ok')
    const next = await p.sit()
    await p.order(next)
    const [fresh] = await root`select id from public.tabs where spot_id = ${p.spot} and status = 'open'`
    expect(fresh.id).not.toBe(p.tabId)
    expect(await money(fresh.id)).toEqual({ total: 4000, paid: 0, reserved: 0, available: 4000, pending: 0 })
    expect(await server(sql`select private.customer_tab(${next}) as r`)).toMatchObject({ total: 4000, paid: 0, charge: null })
    expect(await server(sql`select private.customer_tab(${p.hash}) as r`)).toBeNull()
    expect(await startPayment(p.hash, typed)).toEqual({ result: 'session' })

    // O crédito tardio entra na comanda original, sem reabri-la, e não toca na nova.
    await approve(p.chargeId)
    expect((await tab(p.tabId)).status).toBe('closed')
    expect(await payments(p.tabId)).toEqual([{ amount_cents: 4000 }])
    expect(await money(p.tabId)).toEqual({ total: 4000, paid: 4000, reserved: 0, available: 0, pending: 0 })
    expect(await moves(p.tabId)).toEqual([{ kind: 'released', cents: 4000 }, { kind: 'payment', cents: -4000 }])
    expect(await money(fresh.id)).toEqual({ total: 4000, paid: 0, reserved: 0, available: 4000, pending: 0 })
    expect((await tab(fresh.id)).status).toBe('open')
  })

  it('prova de que ninguém pagou mantém a pendência aberta', async () => {
    const p = await reserved()
    expect(await release(p.owner, p.tabId)).toBe('ok')
    await getDb().execute(sql`select private.move_charge(${p.chargeId}, 'refused', 'screen')`)
    expect(await money(p.tabId)).toMatchObject({ paid: 0, reserved: 0, pending: 4000 })
  })

  it('`reopen_tab` responde `stale` e `list_tabs` identifica a pendência mesmo depois de 12 h', async () => {
    const p = await reserved()
    expect(await release(p.owner, p.tabId)).toBe('ok')
    expect(await act(p.owner, { kind: 'reopen', id: p.tabId })).toBe('stale')
    await root`update public.tabs set closed_at = now() - interval '3 days' where id = ${p.tabId}`
    expect(await listTabs(p.owner, p.id)).toEqual([expect.objectContaining({ id: p.tabId, status: 'closed', debt: 4000 })])
    await approve(p.chargeId)
    expect(await listTabs(p.owner, p.id)).toEqual([])
  })

  it('os lançamentos não são alterados nem apagados, e a aplicação não lê nem grava as tabelas', async () => {
    const p = await reserved()
    expect(await release(p.owner, p.tabId)).toBe('ok')
    expect(await errorCode(root`update public.tab_debt_moves set cents = 1 where tab_id = ${p.tabId}`)).toBe('P0001')
    expect(await errorCode(root`delete from public.tab_debt_moves where tab_id = ${p.tabId}`)).toBe('P0001')
    expect(await errorCode(root`truncate public.tab_debt_moves`)).toBe('P0001')
    for (const table of ['tab_debts', 'tab_debt_moves']) {
      expect(await errorCode(asUser(p.owner, sql.raw(`select * from public.${table}`)))).toBe('42501')
      expect(await errorCode(asUser(p.owner, sql.raw(`insert into public.${table} default values`)))).toBe('42501')
    }
  })
})

describe('ação `release-tab`', () => {
  const run = (user: string, est: string, body: object) => moneyAct(user, est, { kind: 'release-tab', ...body })

  it('dono libera, sem evidência ou com o campo vazio', async () => {
    const p = await reserved()
    expect(await run(p.owner, p.id, { id: p.tabId, reason: REASON })).toEqual({ result: 'ok' })
    const q = await reserved()
    expect(await run(q.owner, q.id, { id: q.tabId, reason: REASON, evidence: '   ' })).toEqual({ result: 'ok' })
    expect((await root`select evidence from public.money_actions where tab_id = ${q.tabId}`)[0].evidence).toBeNull()
  })

  it('recusa outros papéis, justificativa vazia e corpo com campo a mais', async () => {
    const p = await reserved()
    for (const role of STAFF) {
      expect(await run(await member(p.id, role), p.id, { id: p.tabId, reason: REASON })).toEqual({ result: 'forbidden' })
    }
    expect(await run(p.owner, p.id, { id: p.tabId, reason: '' })).toEqual({ result: 'bad' })
    expect(await run(p.owner, p.id, { id: p.tabId })).toEqual({ result: 'bad' })
    expect(await run(p.owner, p.id, { id: p.tabId, reason: REASON, cents: 1 })).toEqual({ result: 'bad' })
    expect(await run(p.owner, p.id, { id: 'x', reason: REASON })).toEqual({ result: 'bad' })
    expect((await tab(p.tabId)).status).toBe('open')
  })

  it('simultânea ao crédito: ou a comanda fecha paga, ou é liberada e o crédito quita a pendência', async () => {
    for (let i = 0; i < 5; i++) {
      const p = await reserved()
      const [answer] = await Promise.all([run(p.owner, p.id, { id: p.tabId, reason: REASON }), approve(p.chargeId)])
      expect(['ok', 'stale']).toContain(answer.result)
      expect((await tab(p.tabId)).status).toBe('closed')
      expect(await payments(p.tabId)).toEqual([{ amount_cents: 4000 }])
      expect(await money(p.tabId)).toMatchObject({ paid: 4000, pending: 0 })
      expect((await debts(p.tabId)).length).toBe(answer.result === 'ok' ? 1 : 0)
      expect(await spotHold(p.spot)).toBe(answer.result === 'ok' ? null : 'paid')
    }
  })

  it('simultânea a pedido novo: o pedido nunca se perde nem fica em comanda liberada sem contar', async () => {
    for (let i = 0; i < 5; i++) {
      const p = await reserved()
      const [answer] = await Promise.all([run(p.owner, p.id, { id: p.tabId, reason: REASON }), p.order(p.hash)])
      const orders = await root`select tab_id from public.orders where establishment_id = ${p.id}`
      expect(orders.every((o) => o.tab_id !== null)).toBe(true)
      const old = await money(p.tabId)
      if (answer.result === 'ok') {
        // O pedido entrou antes e há disponível (recusa), ou depois e abriu outra comanda.
        expect(old).toMatchObject({ total: 4000, pending: 4000 })
      } else {
        expect(answer.result).toBe('stale')
        expect(old).toMatchObject({ total: 8000, pending: 0, available: 4000 })
        expect(await debts(p.tabId)).toEqual([])
      }
    }
  })
})

describe('listas só de leitura (`money_watch`)', () => {
  const watch = async (user: string, est: string) => (await asUser(user, sql`select public.money_watch(${est}) as r`))[0].r as
    { debts: Record<string, unknown>[]; over: Record<string, unknown>[]; decided: Record<string, unknown>[] } | null

  it('são recusadas a outros papéis, a outra barraca e ao servidor sem usuário', async () => {
    const p = await reserved()
    expect(await release(p.owner, p.tabId)).toBe('ok')
    const other = await place()
    const others = [other.owner, other.manager]
    for (const role of STAFF) others.push(await member(p.id, role))
    for (const user of others) {
      expect(await watch(user, p.id)).toBeNull()
      expect(await listWatch(user, p.id)).toEqual({ debts: [], excess: [], over: [], decided: [] })
    }
    expect(await errorCode(getDb().execute(sql`select public.money_watch(${p.id})`))).toBe('42501')
    expect((await watch(other.owner, other.id))!.debts).toEqual([])
  })

  it('pendência aberta com valor, idade, responsável e "sem evidência"; quitada, sai da lista', async () => {
    const p = await reserved()
    expect(await release(p.manager, p.tabId)).toBe('ok')
    await root`update public.tab_debts set created_at = now() - interval '3 days' where tab_id = ${p.tabId}`
    const listed = await listWatch(p.owner, p.id)
    expect(listed.debts).toEqual([expect.objectContaining({
      tabId: p.tabId, spot: 'Mesa 1 (Areia)', cents: 4000, minutes: 3 * 24 * 60, reason: REASON, evidence: 'sem evidência', charges: 1,
    })])
    expect(listed.over).toEqual([])
    await approve(p.chargeId)
    expect((await listWatch(p.owner, p.id)).debts).toEqual([])
  })

  it('comanda com pago acima do total aparece 1 vez, como excedente', async () => {
    const p = await reserved()
    expect(await act(p.owner, { kind: 'pay', id: p.tabId, method: 'cash', cents: 4000, key: randomUUID() })).toBe('closed')
    await approve(p.chargeId)
    const listed = await listWatch(p.owner, p.id)
    expect(listed.excess).toEqual([expect.objectContaining({ tabId: p.tabId, spot: 'Mesa 1 (Areia)', cents: 4000, minutes: 0 })])
    expect(listed.over).toEqual([])
  })

  it('lista as decisões que ainda podem ser revertidas', async () => {
    const p = await reserved()
    await root`update public.online_charges set created_at = created_at - interval '1 hour' where id = ${p.chargeId}`
    await asUser(p.owner, sql`select public.resolve_charge(${p.chargeId}, 'not_charged', ${REASON}, ${EVIDENCE}, 'uncertain')`)
    const [item] = (await listWatch(p.owner, p.id)).decided
    expect(item).toMatchObject({ tabId: p.tabId, cents: 4000, decision: 'not_charged', reason: REASON, evidence: EVIDENCE,
      closed: false, total: 4000, paid: 0, reserved: 0 })
    expect(await moneyAct(p.owner, p.id, { kind: 'revert', id: item.id, reason: REASON, evidence: EVIDENCE })).toMatchObject({ result: 'ok' })
    expect((await listWatch(p.owner, p.id)).decided).toEqual([])
  })
})
