/**
 * Baixa classificada e recuperação de pendência (T40 e T41, RF-24, RF-43, RF-44, RF-45, RNF-05, RNF-12 e CT-06
 * da SPEC pagamentos-duplicados-mercado-pago).
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/db/client'
import { saveAccount } from '@/features/online-payment/account'
import { startPayment } from '@/features/online-payment/charges'
import { listWatch, moneyAct } from '@/features/online-payment/resolve'
import { listTabs } from '@/features/service/staff'
import { fakeMercadoPago } from '../fake-mercado-pago'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, root } from './helpers'

const REASON = 'Cliente foi embora sem pagar a conta'
const EVIDENCE = 'Extrato de hoje, linha das 14h'
/** Quem é da equipe e não dá baixa nem recebe pendência. */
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

/** Mesa de R$ 40,00, sem taxa, liberada com pendência; o cartão que a reservava acabou `refused`, sem nada a receber. */
async function owing({ refused = true, percent = 0 } = {}) {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = ${percent} where id = ${id}`
  const owner = await member(id, 'owner')
  const manager = await member(id, 'manager')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning qr_token`
  expect(await saveAccount(owner, id, tokens)).toBe('ok')
  const hash = randomUUID()
  await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
  await identifyCustomer(hash)
  await getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid,
    ${JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])}::jsonb, '')`)
  const [{ id: tabId }] = await root`select id from public.tabs where establishment_id = ${id}`
  mp.state.card = 'lost'
  await startPayment(hash, { ...typed, cents: 4000 + 40 * percent })
  mp.state.card = 'paid'
  const [{ id: chargeId }] = await root`select id from public.online_charges where establishment_id = ${id}`
  expect((await asUser(owner, sql`select public.release_tab(${tabId}, ${REASON}) as r`))[0].r).toBe('ok')
  if (refused) await move(chargeId, 'refused')
  const [{ id: debtId }] = await root`select id from public.tab_debts where tab_id = ${tabId}`
  return { id, owner, manager, tabId: tabId as string, debtId: debtId as string, chargeId: chargeId as string }
}

const move = (charge: string, state: string, origin = 'screen') => getDb().execute(sql`select private.move_charge(${charge}, ${state}, ${origin})`)
const writeOff = async (user: string, debt: string, category: string | null = 'prejuizo', why: string | null = REASON, evidence: string | null = EVIDENCE) =>
  (await asUser(user, sql`select public.write_off_debt(${debt}, ${category}, ${why}, ${evidence}) as r`))[0].r as string
type Receipt = { method?: string | null; cents?: number | null; key?: string | null; why?: string | null; evidence?: string | null }
const receive = async (user: string, debt: string, { method = 'cash', cents = 1500, key = randomUUID(), why = REASON, evidence = EVIDENCE }: Receipt = {}) =>
  (await asUser(user, sql`select public.receive_debt(${debt}, ${method}, ${cents}, ${key}, ${why}, ${evidence}) as r`))[0].r as string

const money = async (tab: string) => ({ ...(await root`select total, paid, pending, loss, courtesy, excess from private.tab_money(${tab})`)[0] })
const owes = (pending: number, loss = 0, courtesy = 0, paid = 0, excess = 0) => ({ total: 4000, paid, pending, loss, courtesy, excess })
const payments = async (tab: string) => Array.from(await root`select method, amount_cents from public.payments where tab_id = ${tab} and voided_at is null order by created_at`)
const moves = async (tab: string) => Array.from(await root`select kind, cents, written_off_cents, classification
  from public.tab_debt_moves where tab_id = ${tab} order by id`).map((m) => [m.kind, m.cents, m.written_off_cents, m.classification])
const actions = async (tab: string) => Array.from(await root`select * from public.money_actions where tab_id = ${tab} and action like 'debt.%' order by created_at`)
const tabRow = async (tab: string) => (await root`select * from public.tabs where id = ${tab}`)[0]

describe('baixa de pendência', () => {
  it.each([['ausente', null], ['vazia', ''], ['outra', 'perda']])('classificação %s é `bad` e nada é gravado', async (_, category) => {
    const p = await owing()
    expect(await writeOff(p.owner, p.debtId, category)).toBe('bad')
    expect(await money(p.tabId)).toEqual(owes(4000))
    expect(await actions(p.tabId)).toEqual([])
  })

  it.each([
    ['justificativa curta', 'saiu', EVIDENCE], ['sem justificativa', null, EVIDENCE],
    ['sem evidência', REASON, null], ['evidência com cartão', REASON, 'Cartão 4111 1111 1111 1111'],
  ])('%s é `bad`', async (_, why, evidence) => {
    const p = await owing()
    expect(await writeOff(p.owner, p.debtId, 'prejuizo', why, evidence)).toBe('bad')
    expect(await money(p.tabId)).toEqual(owes(4000))
  })

  it('só dono ou gerente da própria barraca; a aplicação sem usuário não executa', async () => {
    const p = await owing()
    const other = await owing()
    const users = [other.owner, other.manager]
    for (const role of STAFF) users.push(await member(p.id, role))
    for (const user of users) expect(await writeOff(user, p.debtId)).toBe('forbidden')
    expect(await writeOff(p.owner, randomUUID())).toBe('forbidden')
    expect(await errorCode(getDb().execute(sql`select public.write_off_debt(${p.debtId}, 'prejuizo', ${REASON}, ${EVIDENCE})`))).toBe('42501')
    expect(await money(p.tabId)).toEqual(owes(4000))
  })

  it.each(['prejuizo', 'cortesia'])('como %s encerra a pendência sem pagamento e sem tocar na comanda', async (category) => {
    const p = await owing()
    const before = await tabRow(p.tabId)
    expect(await writeOff(p.manager, p.debtId, category)).toBe('ok')
    const [loss, courtesy] = category === 'prejuizo' ? [4000, 0] : [0, 4000]
    expect(await money(p.tabId)).toEqual(owes(0, loss, courtesy))
    expect(await payments(p.tabId)).toEqual([])
    expect(await tabRow(p.tabId)).toEqual(before)
    expect(await moves(p.tabId)).toEqual([['released', 4000, 0, null], ['written_off', -4000, 4000, category]])
    const [action, ...rest] = await actions(p.tabId)
    expect(rest).toEqual([])
    expect(action).toMatchObject({ action: 'debt.write_off', actor_id: p.manager, actor_role: 'manager', reason: REASON, evidence: EVIDENCE, cents: 4000 })
    expect(action.values_before).toMatchObject({ pending: 4000, loss: 0, courtesy: 0 })
    expect(action.values_after).toMatchObject({ pending: 0, loss, courtesy, paid: 0 })
    // Sai das pendências abertas, e não aparece como conta paga.
    expect((await listWatch(p.owner, p.id)).debts).toEqual([])
    expect(await listTabs(p.owner, p.id)).toEqual([])
    expect(await writeOff(p.owner, p.debtId, category === 'prejuizo' ? 'cortesia' : 'prejuizo')).toBe('stale')
    expect(await money(p.tabId)).toEqual(owes(0, loss, courtesy))
  })

  it('as pendências listadas levam o identificador que a baixa usa', async () => {
    const p = await owing()
    expect((await listWatch(p.owner, p.id)).debts).toEqual([expect.objectContaining({ id: p.debtId, tabId: p.tabId, cents: 4000 })])
  })

  it('com cobrança não resolvida responde `stale`', async () => {
    const p = await owing({ refused: false })
    expect(await writeOff(p.owner, p.debtId)).toBe('stale')
    expect(await receive(p.owner, p.debtId)).toBe('stale')
    expect(await money(p.tabId)).toEqual(owes(4000))
  })

  it('2 baixas simultâneas deixam 1', async () => {
    for (let i = 0; i < 5; i++) {
      const p = await owing()
      const answers = await Promise.all([writeOff(p.owner, p.debtId, 'prejuizo'), writeOff(p.manager, p.debtId, 'cortesia')])
      expect(answers.sort()).toEqual(['ok', 'stale'])
      const m = await money(p.tabId)
      expect(m.loss + m.courtesy).toBe(4000)
      expect(await actions(p.tabId)).toHaveLength(1)
    }
  })

  it('a classificação gravada não é alterada', async () => {
    const p = await owing()
    expect(await writeOff(p.owner, p.debtId)).toBe('ok')
    expect(await errorCode(root`update public.tab_debt_moves set classification = 'cortesia' where tab_id = ${p.tabId} and classification is not null`)).toBe('P0001')
  })

  it('itens, consumo, estoque, custo e comissão são iguais antes e depois', async () => {
    const p = await owing({ percent: 10 })
    const waiter = await member(p.id, 'waiter')
    await root`update public.orders set approved_by = ${waiter} where tab_id = ${p.tabId}`
    await root`update public.establishments set commission_percent = 50 where id = ${p.id}`
    const [ingredient] = await root`insert into public.ingredients (establishment_id, name, unit, cost_cents) values (${p.id}, 'Peixe', 'kg', 3000) returning id`
    await root`insert into public.stock_moves (establishment_id, ingredient_id, kind, quantity, request_key)
      values (${p.id}, ${ingredient.id}, 'purchase', 5, ${randomUUID()})`
    await root`insert into public.order_item_costs (item_id, establishment_id, unit_cents)
      select i.id, ${p.id}, 1200 from public.order_items i join public.orders o on o.id = i.order_id where o.tab_id = ${p.tabId}
      on conflict (item_id) do update set unit_cents = excluded.unit_cents`
    const snapshot = async () => ({
      items: Array.from(await root`select i.* from public.order_items i join public.orders o on o.id = i.order_id where o.tab_id = ${p.tabId}`),
      orders: Array.from(await root`select * from public.orders where tab_id = ${p.tabId}`),
      stock: Array.from(await root`select * from public.stock_moves where establishment_id = ${p.id} order by created_at`),
      ingredients: Array.from(await root`select * from public.ingredients where establishment_id = ${p.id}`),
      costs: Array.from(await root`select * from public.order_item_costs where establishment_id = ${p.id}`),
      // `money` é o relatório financeiro, que muda com a baixa (`money-report.test.ts`).
      report: (await asUser(p.owner, sql`select public.sales_report(${p.id}, current_date - 1, current_date + 1) - 'money' as r`))[0].r,
    })
    const before = await snapshot()
    expect((before.report as { waiters: { commission: number }[] }).waiters[0].commission).toBeGreaterThan(0)
    expect(await writeOff(p.owner, p.debtId, 'cortesia')).toBe('ok')
    expect(await snapshot()).toEqual(before)
  })
})

describe('recuperação presencial', () => {
  it('R$ 15,00 de R$ 40,00 em prejuízo deixam R$ 25,00, na comanda original e sem reabri-la', async () => {
    const p = await owing()
    expect(await writeOff(p.owner, p.debtId)).toBe('ok')
    const before = await tabRow(p.tabId)
    expect(await receive(p.manager, p.debtId)).toBe('ok')
    expect(await money(p.tabId)).toEqual(owes(0, 2500, 0, 1500))
    expect(await payments(p.tabId)).toEqual([{ method: 'cash', amount_cents: 1500 }])
    expect(await tabRow(p.tabId)).toEqual(before)
    expect((await moves(p.tabId)).slice(2)).toEqual([['recovery', 0, -1500, 'prejuizo']])
    const [, action] = await actions(p.tabId)
    expect(action).toMatchObject({ action: 'debt.receive', actor_id: p.manager, reason: REASON, evidence: EVIDENCE, cents: 1500 })
    expect(action.values_before).toMatchObject({ loss: 4000, paid: 0 })
    expect(action.values_after).toMatchObject({ loss: 2500, paid: 1500 })
    // A baixa original continua como foi feita.
    expect((await moves(p.tabId))[1]).toEqual(['written_off', -4000, 4000, 'prejuizo'])
  })

  it('pendência aberta é recebida em partes, sem ser chamada de recuperação', async () => {
    const p = await owing()
    expect(await receive(p.owner, p.debtId, { method: 'pix' })).toBe('ok')
    expect(await money(p.tabId)).toEqual(owes(2500, 0, 0, 1500))
    expect((await moves(p.tabId)).slice(1)).toEqual([['payment', -1500, 0, null]])
    expect(await receive(p.owner, p.debtId, { method: 'card', cents: 2500 })).toBe('ok')
    expect(await money(p.tabId)).toEqual(owes(0, 0, 0, 4000))
    expect(await receive(p.owner, p.debtId, { cents: 1 })).toBe('stale')
    expect(await writeOff(p.owner, p.debtId)).toBe('stale')
  })

  it('a baixa depois de um recebimento parcial alcança só o que falta', async () => {
    const p = await owing()
    expect(await receive(p.owner, p.debtId)).toBe('ok')
    expect(await writeOff(p.owner, p.debtId)).toBe('ok')
    expect(await money(p.tabId)).toEqual(owes(0, 2500, 0, 1500))
  })

  it('valor baixado como cortesia recusa recebimento', async () => {
    const p = await owing()
    expect(await writeOff(p.owner, p.debtId, 'cortesia')).toBe('ok')
    expect(await receive(p.owner, p.debtId)).toBe('stale')
    expect(await money(p.tabId)).toEqual(owes(0, 0, 4000))
    expect(await payments(p.tabId)).toEqual([])
  })

  it.each<[string, Receipt]>([
    ['acima do valor baixado', { cents: 4001 }], ['zero', { cents: 0 }], ['sem valor', { cents: null }],
    ['meio desconhecido', { method: 'fiado' }], ['sem meio', { method: null }], ['sem chave', { key: null }],
    ['sem justificativa', { why: null }], ['sem evidência', { evidence: null }],
  ])('%s é `bad`', async (_, input) => {
    const p = await owing()
    expect(await writeOff(p.owner, p.debtId)).toBe('ok')
    expect(await receive(p.owner, p.debtId, input)).toBe('bad')
    expect(await payments(p.tabId)).toEqual([])
  })

  it('só dono ou gerente da própria barraca; a aplicação sem usuário não executa', async () => {
    const p = await owing()
    const other = await owing()
    const users = [other.owner, other.manager]
    for (const role of STAFF) users.push(await member(p.id, role))
    for (const user of users) expect(await receive(user, p.debtId)).toBe('forbidden')
    expect(await receive(p.owner, randomUUID())).toBe('forbidden')
    expect(await errorCode(getDb().execute(sql`select public.receive_debt(${p.debtId}, 'cash', 1500, ${randomUUID()}, ${REASON}, ${EVIDENCE})`))).toBe('42501')
    expect(await payments(p.tabId)).toEqual([])
  })

  it('o mesmo envio repetido grava 1 recebimento', async () => {
    const p = await owing()
    const key = randomUUID()
    expect(await receive(p.owner, p.debtId, { key })).toBe('ok')
    expect(await receive(p.owner, p.debtId, { key })).toBe('ok')
    expect(await payments(p.tabId)).toHaveLength(1)
    expect(await actions(p.tabId)).toHaveLength(1)
  })

  it('2 recuperações simultâneas nunca passam do valor baixado', async () => {
    for (let i = 0; i < 5; i++) {
      const p = await owing()
      expect(await writeOff(p.owner, p.debtId)).toBe('ok')
      const answers = await Promise.all([receive(p.owner, p.debtId, { cents: 2500 }), receive(p.manager, p.debtId, { cents: 2500 })])
      expect(answers.sort()).toEqual(['bad', 'ok'])
      expect(await money(p.tabId)).toEqual(owes(0, 1500, 0, 2500))
    }
  })

  it('o dinheiro entra no caixa aberto', async () => {
    const p = await owing()
    expect((await asUser(p.owner, sql`select public.open_cash(${p.id}, 0) as r`))[0].r).toBe('ok')
    expect(await receive(p.owner, p.debtId)).toBe('ok')
    const [row] = await root`select cash_session_id, settled_at, created_by from public.payments where tab_id = ${p.tabId}`
    expect(row.cash_session_id).not.toBeNull()
    expect(row).toMatchObject({ settled_at: null, created_by: p.owner })
  })

  it('recuperação anulada volta para a classificação de onde saiu', async () => {
    const p = await owing()
    expect(await writeOff(p.owner, p.debtId)).toBe('ok')
    expect(await receive(p.owner, p.debtId)).toBe('ok')
    // Nenhuma ação anula recebimento de comanda encerrada ainda; o banco já tem de saber desfazer.
    await root`update public.payments set voided_at = now() where tab_id = ${p.tabId}`
    expect(await money(p.tabId)).toEqual(owes(0, 4000))
    expect((await moves(p.tabId)).at(-1)).toEqual(['recovery_voided', 0, 1500, 'prejuizo'])
    await root`update public.payments set voided_at = null where tab_id = ${p.tabId}`
    expect(await money(p.tabId)).toEqual(owes(0, 2500, 0, 1500))
  })
})

describe('crédito tardio do Mercado Pago', () => {
  it.each(['prejuizo', 'cortesia'])('reduz %s, é marcado como recuperação e entra 1 vez', async (category) => {
    const p = await owing()
    expect(await writeOff(p.owner, p.debtId, category)).toBe('ok')
    await move(p.chargeId, 'approved')
    await move(p.chargeId, 'approved', 'scheduler')
    expect(await money(p.tabId)).toEqual(owes(0, 0, 0, 4000))
    expect(await payments(p.tabId)).toEqual([{ method: 'card', amount_cents: 4000 }])
    expect((await moves(p.tabId)).slice(2)).toEqual([['recovery', 0, -4000, category]])
    expect((await tabRow(p.tabId)).status).toBe('closed')
  })

  it('depois de recuperação presencial do mesmo valor, vira excedente', async () => {
    const p = await owing()
    expect(await writeOff(p.owner, p.debtId)).toBe('ok')
    expect(await receive(p.owner, p.debtId, { cents: 4000 })).toBe('ok')
    await move(p.chargeId, 'approved')
    expect(await money(p.tabId)).toEqual(owes(0, 0, 0, 8000, 4000))
    expect((await moves(p.tabId)).filter(([kind]) => kind === 'recovery')).toEqual([['recovery', 0, -4000, 'prejuizo']])
  })
})

describe('ações de baixa e recuperação', () => {
  type Owing = Awaited<ReturnType<typeof owing>>
  const off = (p: Owing, extra: object = {}) => ({ kind: 'write-off', id: p.debtId, classification: 'prejuizo', reason: REASON, evidence: EVIDENCE, ...extra })
  const back = (p: Owing, extra: object = {}) =>
    ({ kind: 'receive-debt', id: p.debtId, method: 'cash', cents: 1500, key: randomUUID(), reason: REASON, evidence: EVIDENCE, ...extra })
  /** A decisão "não cobrado" mantém a cobrança em acompanhamento: o crédito ainda pode chegar. */
  const undecided = async () => {
    const p = await owing({ refused: false })
    await move(p.chargeId, 'not_charged', 'manual')
    return p
  }
  const recoveries = async (tab: string) => (await moves(tab)).filter(([kind]) => kind === 'recovery')

  it('baixa e recebe pela ação da equipe, com os códigos do banco', async () => {
    const p = await owing()
    const cashier = await member(p.id, 'cashier')
    expect(await moneyAct(cashier, p.id, off(p))).toEqual({ result: 'forbidden' })
    expect(await moneyAct(p.owner, p.id, off(p))).toEqual({ result: 'ok' })
    expect(await moneyAct(p.owner, p.id, off(p))).toEqual({ result: 'stale' })
    expect(await moneyAct(cashier, p.id, back(p))).toEqual({ result: 'forbidden' })
    expect(await moneyAct(p.manager, p.id, back(p))).toEqual({ result: 'ok' })
    expect(await money(p.tabId)).toEqual(owes(0, 2500, 0, 1500))
  })

  it.each([['ausente', undefined], ['nula', null], ['vazia', ''], ['outra', 'perda'], ['com acento', 'prejuízo']])(
    'classificação %s responde `bad`', async (_, classification) => {
      const p = await owing()
      expect(await moneyAct(p.owner, p.id, off(p, { classification }))).toEqual({ result: 'bad' })
      expect(await money(p.tabId)).toEqual(owes(4000))
    })

  it.each<[string, object]>([
    ['sem evidência', { evidence: undefined }], ['valor fracionado', { cents: 10.5 }], ['valor enorme', { cents: 3_000_000_000 }],
    ['valor em texto', { cents: '1500' }], ['meio desconhecido', { method: 'fiado' }], ['chave que não é uuid', { key: '1' }],
    ['campo a mais', { actor: randomUUID() }],
  ])('recebimento %s responde `bad`', async (_, extra) => {
    const p = await owing()
    expect(await moneyAct(p.owner, p.id, back(p, extra))).toEqual({ result: 'bad' })
    expect(await payments(p.tabId)).toEqual([])
  })

  it('baixa concorrente ao crédito: nunca fica prejuízo sobre o que foi pago', async () => {
    for (let i = 0; i < 6; i++) {
      const p = await undecided()
      const [answer] = await Promise.all([moneyAct(p.owner, p.id, off(p)), move(p.chargeId, 'approved', 'scheduler')])
      expect(await money(p.tabId)).toEqual(owes(0, 0, 0, 4000))
      expect(await payments(p.tabId)).toHaveLength(1)
      // Ou o crédito chegou antes e não havia o que baixar, ou veio depois e é recuperação.
      expect(await recoveries(p.tabId)).toHaveLength(answer.result === 'ok' ? 1 : 0)
      expect(['ok', 'stale']).toContain(answer.result)
    }
  })

  it('crédito tardio informado por 2 disparos ao mesmo tempo gera 1 recuperação', async () => {
    for (let i = 0; i < 6; i++) {
      const p = await undecided()
      expect(await moneyAct(p.owner, p.id, off(p))).toEqual({ result: 'ok' })
      await Promise.all([move(p.chargeId, 'approved', 'screen'), move(p.chargeId, 'approved', 'scheduler')])
      expect(await payments(p.tabId)).toHaveLength(1)
      expect(await recoveries(p.tabId)).toEqual([['recovery', 0, -4000, 'prejuizo']])
      expect(await money(p.tabId)).toEqual(owes(0, 0, 0, 4000))
    }
  })
})
