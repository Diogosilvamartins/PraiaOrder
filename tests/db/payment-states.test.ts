/**
 * Estados detalhados da cobrança online, conta de origem e histórico (T04, SPEC pagamentos-duplicados-mercado-pago).
 * As cobranças são montadas pelas funções do banco, com a mesma conexão do app. Só as respostas ao envio
 * e a consulta (T07) passam pelo app, contra o Mercado Pago de teste.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/db/client'
import { saveAccount } from '@/features/online-payment/account'
import { reconcile, startPayment } from '@/features/online-payment/charges'
import { fakeMercadoPago, type Fault } from '../fake-mercado-pago'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, root } from './helpers'

const UNRESOLVED = ['creating', 'waiting_pix', 'in_review', 'uncertain']
const RESOLVED = ['approved', 'refused', 'cancelled', 'expired', 'not_sent', 'not_charged', 'refunded', 'partially_refunded', 'disputed', 'dispute_closed']

const one = async <T>(query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r as T

/** Mesa com um pedido de R$ 40,00 e conta conectada. */
async function place(mpUser = '9001') {
  const id = await newEstablishment()
  const owner = await member(id, 'owner')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning qr_token`
  await asUser(owner, sql`select public.save_payment_account(${id}, ${mpUser}, 'cifrado', 'cifrado', now() + interval '90 days')`)
  const hash = randomUUID()
  await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
  await identifyCustomer(hash)
  await getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])}::jsonb, '')`)
  const [{ id: tabId }] = await root`select id from public.tabs where establishment_id = ${id}`
  return { id, owner, hash, tabId: tabId as string }
}
type Place = Awaited<ReturnType<typeof place>>

const start = async (p: Place, kind: 'pix' | 'card' = 'pix', cents = 4000) =>
  (await one<{ id: string }>(sql`select private.start_charge(${p.hash}, 1, ${kind}, null::uuid, ${cents}::integer) as r`)).id

const move = (id: string, state: string, origin = 'screen', reason: string | null = null, order: string | null = null, code: string | null = null) =>
  one<boolean>(sql`select private.move_charge(${id}, ${state}, ${origin}, ${reason}, ${order}, ${code}) as r`)

const created = (id: string, code: string | null = 'codigo', order: string = randomUUID()) =>
  getDb().execute(sql`select private.charge_created(${id}, ${order}, ${code}, ${null})`)

const charge = async (id: string) => (await root`select status, state, state_at, confirmed_state, review_reason, mp_user_id, mp_order_id, qr_code
  from public.online_charges where id = ${id}`)[0]
const events = async (id: string) => Array.from(await root`select from_state, to_state, origin, reason, actor_id
  from public.charge_events where charge_id = ${id} order by id`).map((e) => ({ ...e }))
const payments = async (id: string) => (await root`select count(*)::int as n from public.payments where charge_id = ${id}`)[0].n as number

/** Cobrança nova levada até o estado pedido, por transições válidas. */
async function chargeIn(state: string, kind: 'pix' | 'card' = 'pix') {
  const p = await place()
  const id = await start(p, kind)
  const path: Record<string, string[]> = {
    creating: [], waiting_pix: ['waiting_pix'], in_review: ['in_review'], uncertain: ['uncertain'],
    approved: ['approved'], refused: ['refused'], cancelled: ['cancelled'], expired: ['expired'], not_sent: ['not_sent'],
    not_charged: ['uncertain', 'not_charged'], refunded: ['approved', 'refunded'], partially_refunded: ['approved', 'partially_refunded'],
    disputed: ['approved', 'disputed'], dispute_closed: ['approved', 'disputed', 'dispute_closed'],
  }
  for (const step of path[state]) expect(await move(id, step, step === 'not_charged' ? 'manual' : 'screen', null, randomUUID())).toBe(true)
  return { p, id }
}

describe('criação', () => {
  it('nasce em criação, com a conta que vai cobrar e um evento', async () => {
    const p = await place('1234')
    const id = await start(p)
    expect(await charge(id)).toMatchObject({ status: 'creating', state: 'creating', mp_user_id: '1234', confirmed_state: null })
    expect((await charge(id)).state_at).toBeInstanceOf(Date)
    expect(await events(id)).toEqual([{ from_state: null, to_state: 'creating', origin: 'send', reason: null, actor_id: null }])
  })
})

describe('transições', () => {
  const valid: [string, string][] = [
    ...['waiting_pix', 'in_review', 'uncertain', 'approved', 'refused', 'cancelled', 'expired', 'not_sent', 'refunded'].map((to): [string, string] => ['creating', to]),
    ...['in_review', 'uncertain', 'approved', 'refused', 'cancelled', 'expired', 'refunded'].map((to): [string, string] => ['waiting_pix', to]),
    ...['uncertain', 'approved', 'refused', 'cancelled', 'expired', 'refunded'].map((to): [string, string] => ['in_review', to]),
    ...['waiting_pix', 'in_review', 'approved', 'refused', 'cancelled', 'expired', 'refunded'].map((to): [string, string] => ['uncertain', to]),
    ...['refused', 'cancelled', 'expired', 'not_sent', 'not_charged'].map((from): [string, string] => [from, 'approved']),
    ['approved', 'refunded'], ['approved', 'partially_refunded'], ['approved', 'disputed'],
    ['partially_refunded', 'refunded'], ['partially_refunded', 'disputed'], ['refunded', 'disputed'], ['disputed', 'dispute_closed'],
  ]
  it.each(valid)('%s -> %s grava 1 evento e mantém o status nos 4 valores', async (from, to) => {
    const { id } = await chargeIn(from)
    const before = (await events(id)).length
    const paid = (await payments(id)) > 0 || to === 'approved'
    expect(await move(id, to, 'screen', null, randomUUID())).toBe(true)
    expect(await charge(id)).toMatchObject({ state: to, status: paid ? 'paid' : UNRESOLVED.includes(to) ? 'pending' : 'ended' })
    expect((await events(id)).slice(before)).toEqual([{ from_state: from, to_state: to, origin: 'screen', reason: null, actor_id: null }])
  })

  it('sem número da ordem, a cobrança não resolvida continua `creating`', async () => {
    for (const to of ['waiting_pix', 'in_review', 'uncertain']) {
      const p = await place()
      const id = await start(p)
      expect(await move(id, to)).toBe(true)
      expect(await charge(id)).toMatchObject({ state: to, status: 'creating' })
    }
  })

  const invalid: [string, string][] = [
    ...['uncertain', 'waiting_pix', 'in_review', 'refused', 'cancelled', 'expired', 'not_sent', 'not_charged', 'creating'].map((to): [string, string] => ['approved', to]),
    ...['refused', 'cancelled', 'expired', 'not_sent', 'not_charged'].flatMap((from) =>
      [...UNRESOLVED, 'refunded'].map((to): [string, string] => [from, to])),
    ['in_review', 'waiting_pix'], ['uncertain', 'not_sent'], ['waiting_pix', 'not_sent'], ['waiting_pix', 'creating'], ['uncertain', 'creating'],
    ['creating', 'partially_refunded'], ['creating', 'disputed'], ['uncertain', 'dispute_closed'],
    ['refunded', 'partially_refunded'], ['dispute_closed', 'disputed'], ['disputed', 'refunded'], ['approved', 'dispute_closed'],
  ]
  it.each(invalid)('%s -> %s é ignorada, sem evento', async (from, to) => {
    const { id } = await chargeIn(from)
    const [before, count] = [await charge(id), (await events(id)).length]
    expect(await move(id, to)).toBe(false)
    expect(await charge(id)).toEqual(before)
    expect((await events(id)).length).toBe(count)
  })

  it('cartão nunca fica aguardando Pix', async () => {
    const { id } = await chargeIn('creating', 'card')
    expect(await move(id, 'waiting_pix')).toBe(false)
  })

  it('consulta que não muda o estado não gera evento nem reinicia o relógio', async () => {
    for (const state of [...UNRESOLVED, ...RESOLVED]) {
      const { id } = await chargeIn(state)
      const [before, count] = [await charge(id), (await events(id)).length]
      expect(await move(id, state, state === 'not_charged' ? 'manual' : 'screen')).toBe(false)
      expect(await charge(id)).toEqual(before)
      expect((await events(id)).length).toBe(count)
    }
  })

  it('guarda número da ordem e código mesmo sem mudar de estado, e não os troca depois', async () => {
    const id = await start(await place())
    await move(id, 'uncertain')
    const count = (await events(id)).length
    const order = randomUUID()
    expect(await move(id, 'uncertain', 'screen', null, order, 'pix-copia-e-cola')).toBe(false)
    expect(await charge(id)).toMatchObject({ status: 'pending', mp_order_id: order, qr_code: 'pix-copia-e-cola' })
    await move(id, 'waiting_pix', 'screen', null, randomUUID(), 'outro')
    expect(await charge(id)).toMatchObject({ mp_order_id: order, qr_code: 'pix-copia-e-cola' })
    expect((await events(id)).length).toBe(count + 1)
  })

  it('"não cobrado" só por decisão manual e nunca com a análise confirmada', async () => {
    const { id } = await chargeIn('uncertain')
    for (const origin of ['send', 'screen', 'scheduler', 'webhook', 'on_demand', 'legacy']) expect(await move(id, 'not_charged', origin)).toBe(false)
    expect(await move(id, 'not_charged', 'manual')).toBe(true)
    expect((await charge(id)).confirmed_state).toBeNull()

    const reviewed = await chargeIn('in_review', 'card')
    expect(await move(reviewed.id, 'not_charged', 'manual')).toBe(false)
    expect(await move(reviewed.id, 'uncertain')).toBe(true)
    expect((await charge(reviewed.id)).confirmed_state).toBe('in_review')
    expect(await move(reviewed.id, 'not_charged', 'manual')).toBe(false)
    expect((await charge(reviewed.id)).state).toBe('uncertain')
  })

  it('estorno parcial ou contestação sem pagamento marca para resolução manual, sem aprovar nem liberar', async () => {
    for (const reason of ['partially_refunded', 'charged_back']) {
      const { id } = await chargeIn('waiting_pix')
      expect(await move(id, 'uncertain', 'screen', reason)).toBe(true)
      expect(await charge(id)).toMatchObject({ state: 'uncertain', status: 'pending', review_reason: reason })
      expect(await payments(id)).toBe(0)
    }
    // Já incerta: a marca nova entra no histórico uma vez só.
    const { id } = await chargeIn('uncertain')
    const count = (await events(id)).length
    expect(await move(id, 'uncertain', 'screen', 'charged_back')).toBe(true)
    expect(await move(id, 'uncertain', 'screen', 'charged_back')).toBe(false)
    expect((await events(id)).slice(count)).toEqual([{ from_state: 'uncertain', to_state: 'uncertain', origin: 'screen', reason: 'charged_back', actor_id: null }])
  })

  it('recusa estado, origem ou motivo fora da lista', async () => {
    const { id } = await chargeIn('creating')
    expect(await errorCode(move(id, 'pago'))).not.toBe('ok')
    expect(await errorCode(move(id, 'uncertain', 'outra'))).not.toBe('ok')
    for (const reason of ['123.456.789-09', 'APP_USR-token', 'ana@exemplo.com', '5573999990000']) {
      expect(await errorCode(move(id, 'uncertain', 'screen', reason))).not.toBe('ok')
    }
    expect((await charge(id)).state).toBe('creating')
    expect(await move(randomUUID(), 'approved')).toBe(false)
  })
})

describe('em criação há mais de 60 s', () => {
  const read = (id: string) => one<string | null>(sql`select private.charge_state(${id}) as r`)
  it('é lida como incerta, sem gravar nada', async () => {
    const { id } = await chargeIn('creating')
    await root`update public.online_charges set state_at = now() - interval '59 seconds' where id = ${id}`
    expect(await read(id)).toBe('creating')
    await root`update public.online_charges set state_at = now() - interval '61 seconds' where id = ${id}`
    expect(await read(id)).toBe('uncertain')
    expect((await charge(id)).state).toBe('creating')
    expect((await events(id)).length).toBe(1)
  })
  it('os outros estados são lidos como estão', async () => {
    const { id } = await chargeIn('waiting_pix')
    await root`update public.online_charges set state_at = now() - interval '1 day' where id = ${id}`
    expect(await read(id)).toBe('waiting_pix')
    expect(await read(randomUUID())).toBeNull()
  })
})

describe('1 pagamento por cobrança', () => {
  const paid = (id: string) => getDb().execute(sql`select private.charge_paid(${id})`)

  it('confirmações repetidas e simultâneas, pelas duas funções', async () => {
    const { p, id } = await chargeIn('waiting_pix')
    await Promise.all([paid(id), move(id, 'approved', 'webhook'), paid(id), move(id, 'approved', 'scheduler'), paid(id)])
    await paid(id)
    expect(await payments(id)).toBe(1)
    expect((await events(id)).filter((e) => e.to_state === 'approved')).toHaveLength(1)
    expect((await root`select status from public.tabs where id = ${p.tabId}`)[0].status).toBe('closed')
  })

  it.each(['refused', 'expired', 'not_charged'])('confirmação tardia depois de %s', async (state) => {
    const { id } = await chargeIn(state)
    await paid(id)
    await paid(id)
    expect(await charge(id)).toMatchObject({ state: 'approved', status: 'paid', confirmed_state: 'approved' })
    expect(await payments(id)).toBe(1)
  })

  it('confirmação tardia com a comanda já fechada', async () => {
    const { p, id } = await chargeIn('waiting_pix')
    await asUser(p.owner, sql`select public.add_payment(${p.tabId}, 'cash', 4000, ${randomUUID()})`)
    await paid(id)
    expect(await payments(id)).toBe(1)
  })

  it('aviso antigo depois da aprovação não altera a cobrança nem o pagamento', async () => {
    const { id } = await chargeIn('approved')
    const before = await charge(id)
    for (const state of ['refused', 'in_review', 'cancelled', 'waiting_pix', 'uncertain']) expect(await move(id, state, 'webhook')).toBe(false)
    await getDb().execute(sql`select private.charge_failed(${id})`)
    await getDb().execute(sql`select private.charge_ended(${id})`)
    await created(id)
    expect(await charge(id)).toEqual(before)
    expect(await payments(id)).toBe(1)
  })

  it('estorno não apaga o pagamento, e a confirmação repetida não o duplica', async () => {
    const { id } = await chargeIn('refunded')
    await paid(id)
    expect(await charge(id)).toMatchObject({ state: 'refunded', status: 'paid' })
    expect(await payments(id)).toBe(1)
  })
})

describe('funções do app anterior', () => {
  it('registrar a ordem deixa o Pix aguardando e o cartão em análise, só a partir da criação', async () => {
    for (const [kind, state] of [['pix', 'waiting_pix'], ['card', 'in_review']] as const) {
      const p = await place()
      const id = await start(p, kind)
      const order = randomUUID()
      await created(id, 'codigo', order)
      await created(id, 'outro')
      expect(await charge(id)).toMatchObject({ status: 'pending', state, confirmed_state: state, mp_order_id: order, qr_code: 'codigo' })
      expect((await events(id)).slice(1)).toEqual([{ from_state: 'creating', to_state: state, origin: 'send', reason: null, actor_id: null }])
    }
  })

  it('charge_failed só encerra depois da folga, como recusada', async () => {
    const { id } = await chargeIn('waiting_pix')
    await getDb().execute(sql`select private.charge_failed(${id})`)
    expect(await charge(id)).toMatchObject({ status: 'pending', state: 'waiting_pix' })
    await root`update public.online_charges set expires_at = now() - interval '16 minutes' where id = ${id}`
    await getDb().execute(sql`select private.charge_failed(${id})`)
    expect(await charge(id)).toMatchObject({ status: 'ended', state: 'refused' })
    expect((await events(id)).at(-1)).toMatchObject({ from_state: 'waiting_pix', to_state: 'refused', origin: 'legacy' })
  })

  it('charge_ended encerra sem afirmar o motivo: estado nulo, 1 evento', async () => {
    const { id } = await chargeIn('waiting_pix')
    await getDb().execute(sql`select private.charge_ended(${id})`)
    await getDb().execute(sql`select private.charge_ended(${id})`)
    expect(await charge(id)).toMatchObject({ status: 'ended', state: null })
    expect((await events(id)).slice(2)).toEqual([{ from_state: 'waiting_pix', to_state: null, origin: 'legacy', reason: null, actor_id: null }])
    // Sem estado, só uma prova de crédito muda a cobrança.
    for (const state of ['refused', 'uncertain', 'refunded']) expect(await move(id, state)).toBe(false)
    expect(await move(id, 'approved')).toBe(true)
  })
})

describe('histórico e acesso', () => {
  it('não guarda código Pix, número da ordem nem chave', async () => {
    const p = await place()
    const id = await start(p)
    await created(id, 'pix-copia-e-cola', `ORD-SIGILOSA-${randomUUID()}`)
    await move(id, 'approved')
    const rows = await root`select * from public.charge_events where charge_id = ${id}`
    expect(Object.keys(rows[0]).sort()).toEqual(['actor_id', 'charge_id', 'created_at', 'establishment_id', 'from_state', 'id', 'origin', 'reason', 'tab_id', 'to_state'])
    expect(JSON.stringify(rows)).not.toMatch(/pix-copia-e-cola|ORD-SIGILOSA|cifrado/)
    expect(rows.every((r) => r.establishment_id === p.id && r.tab_id === p.tabId)).toBe(true)
  })

  it('não altera nem apaga, nem o dono do banco', async () => {
    const { id } = await chargeIn('approved')
    expect(await errorCode(root`update public.charge_events set reason = null where charge_id = ${id}`)).toBe('P0001')
    expect(await errorCode(root`delete from public.charge_events where charge_id = ${id}`)).toBe('P0001')
    expect(await errorCode(root`truncate public.charge_events`)).toBe('P0001')
    expect((await events(id)).length).toBe(2)
  })

  it('a equipe não lê o histórico nem chama as funções novas', async () => {
    const { p, id } = await chargeIn('waiting_pix')
    expect(await errorCode(asUser(p.owner, sql`select * from public.charge_events`))).toBe('42501')
    expect(await errorCode(getDb().execute(sql`select * from public.charge_events`))).toBe('42501')
    expect(await errorCode(asUser(p.owner, sql`select private.move_charge(${id}, 'approved', 'manual')`))).toBe('42501')
    expect(await errorCode(asUser(p.owner, sql`select private.charge_state(${id})`))).toBe('42501')
    expect(await payments(id)).toBe(0)
  })

  it('a transição de uma cobrança não toca a de outro estabelecimento', async () => {
    const mine = await chargeIn('waiting_pix')
    const other = await chargeIn('waiting_pix')
    const [before, history] = [await charge(other.id), await events(other.id)]
    await move(mine.id, 'approved')
    expect(await charge(other.id)).toEqual(before)
    expect(await events(other.id)).toEqual(history)
    expect((await root`select distinct establishment_id from public.charge_events where charge_id = ${mine.id}`).map((r) => r.establishment_id)).toEqual([mine.p.id])
  })
})

describe('envio e consulta pelo app', () => {
  let mp: Awaited<ReturnType<typeof fakeMercadoPago>>
  const lines: unknown[][] = []
  beforeAll(async () => {
    mp = await fakeMercadoPago()
    vi.spyOn(console, 'error').mockImplementation((...args) => { lines.push(args) })
  })
  afterAll(async () => {
    vi.restoreAllMocks()
    await mp.close()
  })

  const tokens = { access_token: 'APP_USR-dono', refresh_token: 'TG-dono', user_id: '9001', expires_in: 15_552_000, public_key: 'APP_USR-publica' }
  const typed = { kind: 'card', parts: 1, cents: 4000, token: 'tok_teste_123', method: 'master', type: 'credit_card', document: { type: 'CPF', number: '12345678909' } }

  async function connected(mpCard: typeof mp.state.card = 'paid') {
    Object.assign(mp.state, { card: mpCard, send: [] })
    const p = await place()
    await saveAccount(p.owner, p.id, tokens)
    const pay = async (kind: 'pix' | 'card') => (await startPayment(p.hash, kind === 'pix' ? { kind, parts: 1 } : typed)).result
    const all = async () => Array.from(await root`select id, status, state, mp_order_id, qr_code, review_reason from public.online_charges
      where tab_id = ${p.tabId} order by created_at`)
    const last = async () => (await all()).at(-1)!
    const check = async () => {
      await root`update public.online_charges set checked_at = null where establishment_id = ${p.id}`
      await reconcile({ establishmentId: p.id })
    }
    return { ...p, pay, all, last, check }
  }
  const posts = () => mp.requests.filter((r) => r.method === 'POST').length

  it.each([
    ['pix', 'paid', 'ok', 'waiting_pix', 'pending'],
    ['card', 'paid', 'ok', 'approved', 'paid'],
    ['card', 'review', 'review', 'in_review', 'pending'],
    ['card', 'action_required', 'review', 'in_review', 'pending'],
  ] as const)('201 válido: %s (%s) responde %s e fica %s', async (kind, mpCard, result, state, status) => {
    const p = await connected(mpCard)
    expect(await p.pay(kind)).toBe(result)
    expect(await p.last()).toMatchObject({ state, status, mp_order_id: mp.orders.at(-1)!.id })
    expect((await events((await p.last()).id)).map((e) => e.to_state)).toEqual(['creating', state])
  })

  const unproven: [string, Fault, string][] = [
    ['200 com corpo ilegível', { status: 200, applied: true }, 'http_200'],
    ['201 com corpo ilegível', { status: 201, applied: true }, 'http_201'],
    ['conexão caída', { applied: true }, 'no_response'],
    ...[400, 401, 403, 404, 409, 423, 429, 500, 503].map((status): [string, Fault, string] => [`${status}`, { status }, `http_${status}`]),
  ]
  describe.each(['pix', 'card'] as const)('sem prova, %s', (kind) => {
    it.each(unproven)('%s: um envio só, incerto e não resolvido', async (_, fault, reason) => {
      const p = await connected()
      mp.state.send = [fault]
      const before = posts()
      expect(await p.pay(kind)).toBe('unknown')
      expect(posts()).toBe(before + 1)
      expect(await p.last()).toMatchObject({ state: 'uncertain', status: 'creating' })
      expect((await events((await p.last()).id)).at(-1)).toMatchObject({ from_state: 'creating', to_state: 'uncertain', reason })
    })
  })

  it.each(['pix', 'card'] as const)('402 no único envio recusa o %s e libera outra tentativa', async (kind) => {
    const p = await connected()
    mp.state.send = [{ status: 402 }]
    expect(await p.pay(kind)).toBe('refused')
    expect(await p.last()).toMatchObject({ state: 'refused', status: 'ended' })
    expect(await p.pay(kind)).toBe('ok')
  })

  it('erro antes de enviar fica não enviado, nada chega ao Mercado Pago e a nova cobrança é aceita', async () => {
    const p = await connected()
    await root`update public.payment_accounts set access_token = 'ilegivel' where establishment_id = ${p.id}`
    const before = posts()
    expect(await p.pay('card')).toBe('failed')
    expect(posts()).toBe(before)
    expect(await p.last()).toMatchObject({ state: 'not_sent', status: 'ended' })
    await saveAccount(p.owner, p.id, tokens)
    expect(await p.pay('card')).toBe('ok')
  })

  it('valor que mudou fica não enviado', async () => {
    const p = await connected()
    expect((await startPayment(p.hash, { kind: 'pix', parts: 1, cents: 5000 })).result).toBe('changed')
    expect(await p.last()).toMatchObject({ state: 'not_sent', status: 'ended' })
  })

  it.each([
    ['failed', 'failed', 'refused'],
    ['failed', 'expired', 'expired'],
    ['canceled', 'canceled', 'cancelled'],
    ['canceled', 'canceled_transaction', 'cancelled'],
    ['canceled', 'expired', 'expired'],
    ['refunded', 'refunded', 'refunded'],
  ])('prova %s / %s encerra na primeira consulta como %s', async (status, detail, state) => {
    const p = await connected()
    await p.pay('pix')
    mp.set(mp.orders.at(-1)!, status, detail)
    await p.check()
    expect(await p.last()).toMatchObject({ state, status: 'ended' })
  })

  it('processed / partially_refunded sem pagamento: entra pelo valor original, 1 vez, marcado para conferir', async () => {
    const p = await connected()
    await p.pay('pix')
    mp.set(mp.orders.at(-1)!, 'processed', 'partially_refunded')
    await p.check()
    await p.check()
    expect(await p.last()).toMatchObject({ state: 'partially_refunded', status: 'paid', review_reason: 'partially_refunded' })
    expect(await payments((await p.last()).id)).toBe(1)
  })

  // A conta recebedora ainda não é lida da ordem (NC-12, P13): a correspondência nunca é segura.
  it.each(['in_process', 'settled'])('charged_back / %s sem pagamento: incerto com marca de revisão, sem aprovar nem liberar', async (detail) => {
    const p = await connected()
    await p.pay('pix')
    mp.set(mp.orders.at(-1)!, 'charged_back', detail)
    await p.check()
    await p.check()
    expect(await p.last()).toMatchObject({ state: 'uncertain', status: 'pending', review_reason: 'dispute_unmatched' })
    expect(await payments((await p.last()).id)).toBe(0)
  })

  it('Pix aguardando continua aguardando; situação desconhecida vira incerta e não mostra o mesmo Pix como pronto', async () => {
    const p = await connected()
    await p.pay('pix')
    await p.check()
    expect(await p.last()).toMatchObject({ state: 'waiting_pix', status: 'pending' })
    mp.set(mp.orders.at(-1)!, 'created', 'created')
    await p.check()
    expect(await p.last()).toMatchObject({ state: 'uncertain', status: 'pending' })
    const before = posts()
    expect(await p.pay('pix')).toBe('unknown')
    expect(posts()).toBe(before)
  })

  it.each(['waiting_payment', 'waiting_transfer'])('cartão incerto volta à análise na consulta com %s', async (detail) => {
    const p = await connected('review')
    expect(await p.pay('card')).toBe('review')
    const order = mp.orders.at(-1)!
    mp.set(order, 'created', 'created')
    await p.check()
    const { id } = await p.last()
    expect(await p.last()).toMatchObject({ state: 'uncertain', status: 'pending' })
    mp.set(order, 'action_required', detail)
    await p.check()
    expect(await p.last()).toMatchObject({ id, state: 'in_review', status: 'pending' })
    expect(await payments(id)).toBe(0)
  })

  it('cartão em análise não vira aguardando Pix na consulta', async () => {
    const p = await connected('review')
    await p.pay('card')
    mp.set(mp.orders.at(-1)!, 'action_required', 'waiting_payment')
    await p.check()
    expect(await p.last()).toMatchObject({ state: 'in_review', status: 'pending' })
  })

  it('os logs não levam token, documento, e-mail nem código Pix', () => {
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.flat().join(' ')).not.toMatch(/APP_USR|TG-|tok_teste|12345678909|@|00020126|ilegivel|params/)
  })
})

type Row = Record<string, unknown>

/**
 * Desfaz a migração dentro de uma transação, monta linhas no formato antigo, aplica o arquivo de novo
 * com o dono do banco (sujeito ao RLS, como no Neon) e desfaz tudo no fim.
 */
describe('linhas gravadas antes da migração', () => {
  const rollback = new Error('rollback')
  const migration = readFileSync('db/migrations/20261227000001_charge_states.sql', 'utf8')

  it('ganham estado e conta de origem sem perder o status; sem prova, a conta fica nula', async () => {
    const p = await place('antiga')
    const other = await place('outra')
    let rows: Row[] = []
    const ids: Record<string, string> = {}
    await root.begin(async (tx) => {
      await tx`set local role praia_owner`
      // A visão de estornos depende de state e mp_user_id. O rollback restaura a visão junto com as colunas.
      await tx`drop view private.refundable_orders`
      await tx.unsafe(`drop table public.charge_events;
        drop function private.move_charge(uuid, text, text, text, text, text), private.charge_state(uuid), private.charge_events_frozen();
        alter table public.online_charges drop column state, drop column state_at, drop column confirmed_state, drop column review_reason, drop column mp_user_id`)
      const old = async (name: string, place: Place, status: string, kind: string, age: string) => {
        const [row] = await tx`insert into public.online_charges (establishment_id, tab_id, amount_cents, status, kind, created_at)
          values (${place.id}, ${place.tabId}, 100, ${status}, ${kind}, now() - ${age}::interval) returning id`
        ids[name] = row.id
      }
      const log = (est: string, action: string, age: string, user?: string) => tx`
        insert into public.audit_log (establishment_id, action, details, created_at)
        values (${est}, ${action}, ${tx.json(user ? { mp_user_id: user } : {})}, now() - ${age}::interval)`
      // `antiga` desde há 10 dias; removida há 5; `nova` desde há 3.
      await tx`reset role`
      await tx`delete from public.audit_log where establishment_id in (${p.id}, ${other.id})`
      await log(p.id, 'payment_account.connected', '10 days', 'antiga')
      await log(p.id, 'payment_account.removed', '5 days')
      await log(p.id, 'payment_account.connected', '3 days', 'nova')
      await tx`set local role praia_owner`
      await old('creating', p, 'creating', 'pix', '2 days')
      await old('pix', p, 'pending', 'pix', '8 days')
      await old('card', p, 'pending', 'card', '1 day')
      await old('paid', p, 'paid', 'pix', '8 days')
      await old('ended', p, 'ended', 'card', '40 days')
      await old('removed', p, 'pending', 'pix', '4 days')
      await old('before', p, 'pending', 'pix', '20 days')
      await old('unproven', other, 'pending', 'pix', '1 day')
      await tx.unsafe(migration)
      await tx`reset role`
      rows = Array.from(await tx<Row[]>`select id, status, state, confirmed_state, mp_user_id, state_at = created_at as dated
        from public.online_charges where establishment_id in (${p.id}, ${other.id})`)
      throw rollback
    }).catch((error) => { if (error !== rollback) throw error })

    const of = (name: string) => {
      const row = { ...rows.find((r) => r.id === ids[name]) }
      delete row.id
      return row
    }
    expect(rows).toHaveLength(8)
    expect(of('creating')).toEqual({ status: 'creating', state: 'creating', confirmed_state: null, mp_user_id: 'nova', dated: true })
    expect(of('pix')).toEqual({ status: 'pending', state: 'waiting_pix', confirmed_state: 'waiting_pix', mp_user_id: 'antiga', dated: true })
    expect(of('card')).toEqual({ status: 'pending', state: 'in_review', confirmed_state: 'in_review', mp_user_id: 'nova', dated: true })
    expect(of('paid')).toEqual({ status: 'paid', state: 'approved', confirmed_state: 'approved', mp_user_id: 'antiga', dated: true })
    expect(of('ended')).toEqual({ status: 'ended', state: null, confirmed_state: null, mp_user_id: null, dated: null })
    expect(of('removed').mp_user_id).toBeNull()
    expect(of('before').mp_user_id).toBeNull()
    // Sem registro no próprio estabelecimento, não vale a conta atual nem a de outro.
    expect(of('unproven').mp_user_id).toBeNull()
  })
})
