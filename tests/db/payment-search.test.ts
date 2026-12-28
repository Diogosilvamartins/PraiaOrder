/**
 * Conciliação das cobranças sem resposta (SPEC pagamentos-duplicados-mercado-pago).
 * Seleção com intervalo progressivo (T08), feita pelas funções do banco com a mesma conexão do app.
 * Busca pela referência e conciliação (T09), pelo app, contra o Mercado Pago de teste.
 * A rota que o delivery consulta (T10), com o cookie e o `after` do Next trocados.
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as deliveryState } from '@/app/delivery/[code]/[orderId]/estado/route'
import { getDb } from '@/db/client'
import { hashToken, newToken } from '@/features/customer/session'
import { placeDelivery } from '@/features/delivery/delivery'
import { accessToken, saveAccount } from '@/features/online-payment/account'
import { reconcile, startPayment } from '@/features/online-payment/charges'
import { searchOrders } from '@/features/online-payment/mercado-pago'
import { fakeMercadoPago, type FakeOrder } from '../fake-mercado-pago'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, root } from './helpers'

/** O aparelho que pede a entrega e o que o Next deixaria para depois da resposta. */
const next = vi.hoisted(() => ({ cookie: '', later: [] as (() => Promise<unknown>)[] }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: next.cookie }) }) }))
vi.mock('next/server', async (original) => ({
  ...await original<typeof import('next/server')>(), after: (task: () => Promise<unknown>) => { next.later.push(task) },
}))

const tokens = (who: string) => ({ access_token: `APP_USR-${who}`, refresh_token: `TG-${who}`, user_id: who, expires_in: 15_552_000, public_key: 'APP_USR-publica' })

/** Mesa com um pedido de R$ 40,00 e conta conectada. */
async function place(mpUser = '9001') {
  const id = await newEstablishment()
  const owner = await member(id, 'owner')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning qr_token`
  expect(await saveAccount(owner, id, tokens(mpUser))).toBe('ok')
  const hash = randomUUID()
  await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
  await identifyCustomer(hash)
  await getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])}::jsonb, '')`)
  const [{ id: tabId }] = await root`select id from public.tabs where establishment_id = ${id}`
  return { id, owner, hash, mpUser, tabId: tabId as string }
}
type Place = Awaited<ReturnType<typeof place>>

/** Cobrança enviada e sem resposta: incerta, sem número da ordem. */
async function uncertain(p: Place, kind: 'pix' | 'card' = 'card') {
  const [row] = await getDb().execute(sql`select private.start_charge(${p.hash}, 1, ${kind}, null::uuid, 4000::integer) as r`)
  const { id } = row.r as { id: string }
  await getDb().execute(sql`select private.move_charge(${id}, 'uncertain', 'send', 'no_response')`)
  return id
}

type Claimed = { id: string; establishment_id: string; order_id: string | null; cents: number; kind: string; mp_user_id: string }

const claim = async (where: { est?: string; hash?: string; charge?: string; onDemand?: boolean; batch?: number }) =>
  Array.from(await getDb().execute(sql`select * from private.claim_unresolved(${where.est ?? null}::uuid, ${where.hash ?? null},
    ${where.charge ?? null}::uuid, ${where.onDemand ?? false}, ${where.batch ?? 5})`)) as Claimed[]
const ids = async (where: Parameters<typeof claim>[0]) => (await claim(where)).map((c) => c.id)

const checked = (id: string, ok: boolean, retryAfter: number | null = null) =>
  getDb().execute(sql`select private.charge_checked(${id}, ${ok}, ${retryAfter}::integer)`)

/** Faz a última consulta e a criação parecerem mais antigas, em segundos. */
const backdate = (id: string, since: { checked?: number; created?: number }) => root`update public.online_charges set
  checked_at = case when ${since.checked ?? null}::float8 is null then checked_at else now() - make_interval(secs => ${since.checked ?? 0}) end,
  created_at = case when ${since.created ?? null}::float8 is null then created_at else now() - make_interval(secs => ${since.created ?? 0}) end
  where id = ${id}`

describe('seleção de cobranças não resolvidas', () => {
  it('devolve a cobrança sem número da ordem, com valor, meio e conta de origem', async () => {
    const p = await place('7001')
    const id = await uncertain(p)
    expect(await claim({ est: p.id })).toEqual([expect.objectContaining(
      { id, establishment_id: p.id, order_id: null, cents: 4000, kind: 'card', mp_user_id: '7001' })])
  })

  it('não devolve a mesma cobrança duas vezes em menos de 6 s', async () => {
    const p = await place()
    const id = await uncertain(p)
    expect(await ids({ est: p.id })).toEqual([id])
    await backdate(id, { checked: 5 })
    expect(await ids({ est: p.id })).toEqual([])
    expect(await ids({ hash: p.hash })).toEqual([])
    await backdate(id, { checked: 7 })
    expect(await ids({ hash: p.hash })).toEqual([id])
  })

  it('chamadas simultâneas devolvem a cobrança uma vez só', async () => {
    const p = await place()
    const id = await uncertain(p)
    for (let i = 0; i < 10; i++) {
      await root`update public.online_charges set checked_at = null where id = ${id}`
      const all = await Promise.all([ids({ est: p.id }), ids({ hash: p.hash }), ids({ est: p.id, onDemand: true }), ids({ est: p.id, charge: id })])
      expect(all.flat()).toEqual([id])
    }
  })

  it('o intervalo cresce com a idade: 1/50 dela', async () => {
    const p = await place()
    const id = await uncertain(p)
    await backdate(id, { created: 3600, checked: 60 })
    expect(await ids({ est: p.id })).toEqual([])
    await backdate(id, { checked: 80 })
    expect(await ids({ est: p.id })).toEqual([id])
  })

  it('a consulta sob demanda ignora o intervalo por idade, mas não os 6 s', async () => {
    const p = await place()
    const id = await uncertain(p)
    await backdate(id, { created: 3600, checked: 5 })
    expect(await ids({ est: p.id, onDemand: true })).toEqual([])
    await backdate(id, { checked: 10 })
    expect(await ids({ est: p.id, onDemand: true })).toEqual([id])
  })

  it('respeita Retry-After, inclusive sob demanda', async () => {
    const p = await place()
    const id = await uncertain(p)
    expect(await ids({ est: p.id })).toEqual([id])
    await checked(id, false, 120)
    await backdate(id, { checked: 60 })
    expect(await ids({ est: p.id })).toEqual([])
    expect(await ids({ est: p.id, onDemand: true })).toEqual([])
    await root`update public.online_charges set retry_at = now() - interval '1 second' where id = ${id}`
    expect(await ids({ est: p.id })).toEqual([id])
  })

  it('só a consulta com resposta conta como bem-sucedida', async () => {
    const p = await place()
    const id = await uncertain(p)
    const row = async () => (await root`select checked_ok_at, retry_at from public.online_charges where id = ${id}`)[0]
    await checked(id, false, 30)
    expect((await row()).checked_ok_at).toBeNull()
    expect((await row()).retry_at).toBeInstanceOf(Date)
    await checked(id, true)
    expect((await row()).checked_ok_at).toBeInstanceOf(Date)
    expect((await row()).retry_at).toBeNull()
  })

  it('cobrança resolvida e envio ainda em andamento ficam de fora', async () => {
    const p = await place()
    const id = await uncertain(p)
    await getDb().execute(sql`select private.move_charge(${id}, 'refused', 'screen')`)
    expect(await ids({ est: p.id })).toEqual([])
    const [row] = await getDb().execute(sql`select private.start_charge(${p.hash}, 1, 'pix', null::uuid, 4000::integer) as r`)
    const sending = (row.r as { id: string }).id
    expect(await ids({ est: p.id })).toEqual([])
    await root`update public.online_charges set state_at = now() - interval '61 seconds' where id = ${sending}`
    expect(await ids({ est: p.id })).toEqual([sending])
  })

  it('cobrança de uma conta que não está mais conectada não é devolvida', async () => {
    const p = await place('7002')
    const id = await uncertain(p)
    await root`update public.payment_accounts set mp_user_id = '7003' where establishment_id = ${p.id}`
    expect(await ids({ est: p.id })).toEqual([])
    await root`update public.payment_accounts set mp_user_id = '7002' where establishment_id = ${p.id}`
    expect(await ids({ est: p.id })).toEqual([id])
  })

  it('não devolve cobrança de outro estabelecimento', async () => {
    const [a, b] = [await place(), await place()]
    const [first, second] = [await uncertain(a), await uncertain(b)]
    expect(await ids({ est: a.id, charge: second })).toEqual([])
    expect(await ids({ hash: a.hash, charge: second })).toEqual([])
    expect(await ids({ est: a.id })).toEqual([first])
    expect(await ids({ hash: b.hash })).toEqual([second])
  })

  it('respeita o limite pedido, começando pelas nunca consultadas', async () => {
    const p = await place()
    const old = await uncertain(p)
    await backdate(old, { checked: 60 })
    const fresh = await uncertain(p, 'pix')
    expect(await ids({ est: p.id, batch: 1 })).toEqual([fresh])
    expect(await ids({ est: p.id, batch: 1 })).toEqual([old])
  })

  it('exige um escopo só: estabelecimento ou sessão', async () => {
    const p = await place()
    expect(await errorCode(claim({}))).toBe('42501')
    expect(await errorCode(claim({ est: p.id, hash: p.hash }))).toBe('42501')
  })

  it('o usuário da equipe não executa as funções novas nem lê as ordens', async () => {
    const p = await place()
    const id = await uncertain(p)
    for (const query of [
      sql`select * from private.claim_unresolved(${p.id}::uuid, null, null, false, 5)`,
      sql`select private.charge_checked(${id}, true, null)`,
      sql`select private.charge_found(${id}, '[]'::jsonb)`,
      sql`select * from public.charge_orders`,
    ]) expect(await errorCode(asUser(p.owner, query))).toBe('42501')
    expect(await errorCode(getDb().execute(sql`select * from public.charge_orders`))).toBe('42501')
  })
})

describe('busca pela referência e conciliação', () => {
  let mp: Awaited<ReturnType<typeof fakeMercadoPago>>
  let logged: ReturnType<typeof vi.spyOn>
  beforeAll(async () => {
    mp = await fakeMercadoPago()
    logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  beforeEach(() => {
    Object.assign(mp.state, { card: 'paid', send: [], search: [], delay: 0, emptySearch: false, looseSearch: false })
    mp.requests.length = 0
  })
  afterAll(async () => {
    vi.restoreAllMocks()
    await mp.close()
  })

  /** Cartão ou Pix criado no Mercado Pago, sem resposta para o app. */
  async function lost(kind: 'card' | 'pix' = 'card', mpUser = '9001') {
    const p = await place(mpUser)
    if (kind === 'card') mp.state.card = 'lost'
    else mp.state.send = [{ applied: true }]
    const body = kind === 'pix' ? { kind, parts: 1 }
      : { kind, parts: 1, cents: 4000, token: 'tok_teste_123', method: 'master', type: 'credit_card', document: { type: 'CPF', number: '12345678909' } }
    expect((await startPayment(p.hash, body)).result).toBe('unknown')
    mp.state.card = 'paid'
    const order = mp.orders[mp.orders.length - 1]
    const [{ id: chargeId }] = await root`select id from public.online_charges where tab_id = ${p.tabId}`
    return { ...p, order, chargeId: chargeId as string }
  }
  type Lost = Awaited<ReturnType<typeof lost>>

  const charge = async (p: Lost) => (await root`select status, state, review_reason, mp_order_id, qr_code, retry_at, checked_ok_at
    from public.online_charges where id = ${p.chargeId}`)[0]
  const paid = async (p: Lost) => Array.from(await root`select amount_cents from public.payments where tab_id = ${p.tabId}`).map((r) => r.amount_cents as number)
  const known = async (p: Lost) => Array.from(await root`select mp_order_id, state from public.charge_orders where charge_id = ${p.chargeId} order by id`)
    .map((r) => [r.mp_order_id, r.state])
  /** Os testes não esperam o intervalo entre consultas. */
  const due = (p: Lost) => root`update public.online_charges set checked_at = null, retry_at = null where id = ${p.chargeId}`
  const check = async (p: Lost) => {
    await due(p)
    await reconcile({ establishmentId: p.id })
  }
  const twin = (of: FakeOrder, change: Partial<FakeOrder> = {}) => {
    const copy = { ...of, id: `${of.id}B`, ...change }
    mp.orders.push(copy)
    return copy
  }
  const untouched = async (p: Lost) => {
    expect(await charge(p)).toMatchObject({ status: 'creating', state: 'uncertain', mp_order_id: null })
    expect(await paid(p)).toEqual([])
  }

  it('busca pela referência, com período de até 30 dias que cobre a criação', async () => {
    const p = await lost()
    const created = new Date(Date.now() - 45 * 86_400_000)
    p.order.created_date = created.toISOString()
    const found = await searchOrders('APP_USR-9001', { id: p.chargeId, cents: 4000, kind: 'card', createdAt: created })
    expect(found).toEqual([expect.objectContaining({ orderId: p.order.id, state: 'approved', code: null })])
    const url = new URL(mp.requests.at(-1)!.url, 'http://mp')
    expect(url.pathname).toBe('/v1/orders')
    expect(url.searchParams.get('external_reference')).toBe(p.chargeId)
    const [begin, end] = [Date.parse(url.searchParams.get('begin_date')!), Date.parse(url.searchParams.get('end_date')!)]
    expect(end - begin).toBeLessThanOrEqual(30 * 86_400_000)
    expect(begin).toBeLessThan(created.getTime())
    expect(end).toBeGreaterThan(created.getTime())
  })

  it('cartão sem resposta e cobrado entra na comanda 1 vez', async () => {
    const p = await lost()
    await check(p)
    await check(p)
    expect(await paid(p)).toEqual([4000])
    expect(await charge(p)).toMatchObject({ status: 'paid', state: 'approved', mp_order_id: p.order.id })
    expect((await charge(p)).checked_ok_at).toBeInstanceOf(Date)
    expect((await root`select status from public.tabs where id = ${p.tabId}`)[0].status).toBe('closed')
  })

  it('conciliações simultâneas registram 1 pagamento', async () => {
    const p = await lost()
    await due(p)
    await Promise.all([reconcile({ establishmentId: p.id }), reconcile({ hash: p.hash }), reconcile({ establishmentId: p.id })])
    expect(await paid(p)).toEqual([4000])
    expect(mp.requests.filter((r) => r.method === 'GET')).toHaveLength(1)
  })

  it('Pix em aberto encontrado passa a aguardando Pix, mesmo sem o código', async () => {
    const p = await lost('pix')
    await check(p)
    expect(await charge(p)).toMatchObject({ status: 'pending', state: 'waiting_pix', mp_order_id: p.order.id, qr_code: null })
    expect(await paid(p)).toEqual([])
    // Com o número da ordem, a consulta seguinte é por id.
    mp.pay(p.order)
    mp.requests.length = 0
    await check(p)
    expect(mp.requests.map((r) => r.url)).toEqual([`/v1/orders/${p.order.id}`])
    expect(await paid(p)).toEqual([4000])
  })

  it('Pix pago encontrado entra na comanda', async () => {
    const p = await lost('pix')
    mp.pay(p.order)
    await check(p)
    expect(await paid(p)).toEqual([4000])
  })

  it.each([['failed', 'failed', 'refused'], ['canceled', 'canceled_transaction', 'cancelled']])(
    'ordem encontrada como %s encerra na mesma consulta', async (status, detail, state) => {
      const p = await lost()
      mp.set(p.order, status, detail)
      await check(p)
      expect(await charge(p)).toMatchObject({ status: 'ended', state })
      expect(await paid(p)).toEqual([])
    })

  it.each([['valor', { total_amount: '45.00' }], ['referência', { external_reference: randomUUID() }]])(
    'ordem com %s diferente não altera a cobrança', async (_, change) => {
      const p = await lost()
      Object.assign(p.order, change)
      mp.state.looseSearch = true
      await check(p)
      await untouched(p)
      expect(await known(p)).toEqual([])
    })

  it('buscas vazias repetidas não encerram, inclusive bem depois da criação', async () => {
    const p = await lost()
    mp.state.emptySearch = true
    for (let i = 0; i < 3; i++) await check(p)
    await root`update public.online_charges set created_at = created_at - interval '2 days' where id = ${p.chargeId}`
    await check(p)
    await untouched(p)
    expect((await charge(p)).checked_ok_at).toBeInstanceOf(Date)
    mp.state.emptySearch = false
    await check(p)
    expect(await paid(p)).toEqual([4000])
  })

  it.each([
    ['500', { status: 500 }], ['429 sem Retry-After', { status: 429 }], ['conexão derrubada', {}],
  ])('%s na busca mantém o estado, e a consulta seguinte resolve', async (_, fault) => {
    const p = await lost()
    mp.state.search = [fault]
    await check(p)
    await untouched(p)
    expect((await charge(p)).checked_ok_at).toBeNull()
    await check(p)
    expect(await paid(p)).toEqual([4000])
  })

  it('timeout não encerra, e nenhuma transação fica aberta durante a chamada', async () => {
    const p = await lost()
    mp.state.delay = 6_000
    await due(p)
    const running = reconcile({ establishmentId: p.id })
    await vi.waitFor(() => expect(mp.requests.some((r) => r.method === 'GET')).toBe(true))
    await root.begin((tx) => tx`select 1 from public.tabs where id = ${p.tabId} for update nowait`)
    await running
    await untouched(p)
    expect((await charge(p)).checked_ok_at).toBeNull()
  })

  it('429 com Retry-After adia a consulta seguinte', async () => {
    const p = await lost()
    mp.state.search = [{ status: 429, retryAfter: 120 }]
    await check(p)
    expect((await charge(p)).retry_at.getTime()).toBeGreaterThan(Date.now() + 100_000)
    await root`update public.online_charges set checked_at = null where id = ${p.chargeId}`
    mp.requests.length = 0
    await reconcile({ establishmentId: p.id })
    expect(mp.requests).toEqual([])
    await untouched(p)
  })

  it('formato inesperado da busca conta como falha e não libera valor', async () => {
    const p = await lost()
    Object.assign(p.order, { status: 7 })
    await check(p)
    await untouched(p)
    expect((await charge(p)).checked_ok_at).toBeNull()
  })

  it('duas ordens, só uma aprovada: fica reservada para resolução manual, com as duas no histórico', async () => {
    const p = await lost()
    const other = twin(p.order, { status: 'failed', status_detail: 'failed' })
    await check(p)
    await check(p)
    await untouched(p)
    expect(await charge(p)).toMatchObject({ review_reason: 'duplicate_order' })
    expect(await known(p)).toEqual([[p.order.id, 'approved'], [other.id, 'refused']])
    const events = await root`select 1 from public.charge_events where charge_id = ${p.chargeId} and reason = 'duplicate_order'`
    expect(events).toHaveLength(1)
  })

  it('duas ordens aprovadas: 1 pagamento, e a segunda fica guardada', async () => {
    const p = await lost()
    const other = twin(p.order)
    await check(p)
    await check(p)
    expect(await paid(p)).toEqual([4000])
    expect(await charge(p)).toMatchObject({ status: 'paid', state: 'approved', mp_order_id: p.order.id })
    expect(await known(p)).toEqual([[p.order.id, 'approved'], [other.id, 'approved']])
  })

  it('cada estabelecimento é consultado com a própria chave, e a falha de um não impede o outro', async () => {
    const [a, b] = [await lost('card', '8001'), await lost('card', '8002')]
    mp.requests.length = 0
    mp.state.search = [{ status: 500 }]
    await check(a)
    await check(b)
    expect(mp.requests.map((r) => r.authorization)).toEqual(['Bearer APP_USR-8001', 'Bearer APP_USR-8002'])
    await untouched(a)
    expect(await paid(b)).toEqual([4000])
  })

  it('a chave de outra conta não é usada', async () => {
    const p = await place('8003')
    expect(await accessToken(p.id, '8003')).toBe('APP_USR-8003')
    expect(await accessToken(p.id, '8004')).toBeNull()
  })

  it('delivery: cartão incerto, sem cobrança na tela, é consultado quando a tela consulta o estado', async () => {
    const id = await newEstablishment()
    const [{ queue_code: code }] = await root`update public.establishments set delivery_enabled = true where id = ${id} returning queue_code`
    const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
    const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
    expect(await saveAccount(await member(id, 'owner'), id, tokens('9001'))).toBe('ok')
    next.cookie = newToken()
    const order = await placeDelivery(code, {
      key: randomUUID(), name: 'Ana', whatsapp: `739${Math.floor(10_000_000 + Math.random() * 89_999_999)}`, address: 'Rua do Porto, 12', reference: 'Portão verde',
      point: null, pay: 'online', changeFor: null, note: '', items: [{ productId: product.id, quantity: 1, optionIds: [] }],
    }, next.cookie)
    if ('error' in order) throw new Error(order.error)
    mp.state.card = 'lost'
    expect((await startPayment(hashToken(next.cookie), { kind: 'card', cents: 4000, token: 'tok_teste_123', method: 'master', type: 'credit_card' }, { id: order.id })).result).toBe('unknown')
    mp.state.card = 'paid'
    const [seen] = await getDb().execute(sql`select private.delivery_track(${code}, ${hashToken(next.cookie)}, ${order.id}) as r`)
    expect((seen.r as { charge: unknown }).charge).toBeNull()
    next.later = []
    const response = await deliveryState(new Request('http://praia') as never, { params: Promise.resolve({ code, orderId: order.id }) })
    expect(response.status).toBe(200)
    await Promise.all(next.later.map((task) => task()))
    const payments = await root`select amount_cents from public.payments where establishment_id = ${id}`
    expect(Array.from(payments).map((p) => p.amount_cents)).toEqual([4000])
  })

  it('o log da falha não leva chave nem documento', () => {
    const text = JSON.stringify(logged.mock.calls)
    expect(text).not.toMatch(/APP_USR|12345678909|tok_teste/)
  })
})
