/**
 * Prazo de resolução manual e conciliação sob demanda (SPEC pagamentos-duplicados-mercado-pago).
 * Prazo e lista de casos (T12), pelas funções do banco, chamadas como a aplicação chama.
 * Conciliar agora (T13), pela rota da equipe, contra o Mercado Pago de teste, com a sessão e o `after` do Next trocados.
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/e/[establishmentId]/pagamentos/acao/route'
import { getDb } from '@/db/client'
import { saveAccount } from '@/features/online-payment/account'
import { reconcile, startPayment } from '@/features/online-payment/charges'
import { fakeMercadoPago } from '../fake-mercado-pago'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, root } from './helpers'

const next = vi.hoisted(() => ({ user: null as { id: string } | null }))
vi.mock('@/auth/session-check', () => ({ sessionUser: async () => next.user }))
vi.mock('next/server', async (original) => ({ ...await original<typeof import('next/server')>(), after: () => {} }))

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

async function start(p: Place, kind: 'pix' | 'card') {
  const [row] = await getDb().execute(sql`select private.start_charge(${p.hash}, 1, ${kind}, null::uuid, 4000::integer) as r`)
  return (row.r as { id: string }).id
}
const move = (id: string, state: string, reason: string | null = null) =>
  getDb().execute(sql`select private.move_charge(${id}, ${state}, 'screen', ${reason})`)

type State = 'creating' | 'waiting_pix' | 'in_review' | 'uncertain'
async function charge(p: Place, kind: 'pix' | 'card', state: State) {
  const id = await start(p, kind)
  if (state !== 'creating') await move(id, state)
  return id
}

/** Minutos desde a criação e, no Pix, desde o vencimento (negativo: ainda não venceu). */
const age = (id: string, { created = 0, expired }: { created?: number; expired?: number }) => root`update public.online_charges set
  created_at = now() - make_interval(secs => ${created * 60}), state_at = now() - make_interval(secs => ${created * 60}),
  expires_at = case when ${expired ?? null}::float8 is null then expires_at else now() - make_interval(secs => ${(expired ?? 0) * 60}) end
  where id = ${id}`

type Case = {
  charge_id: string; tab_id: string; spot: string; cents: number; kind: string; state: string; mark: string
  attempts: number; created_at: Date | string; history: { from: string | null; to: string | null; origin: string; reason: string | null }[]
}
const cases = async (user: string, est: string) => await asUser(user, sql`select * from public.payment_cases(${est}::uuid)`) as unknown as Case[]
const marked = async (p: Place) => (await cases(p.owner, p.id)).map((c) => c.charge_id)
const row = async (id: string) => (await root`select status, state, review_reason, amount_cents from public.online_charges where id = ${id}`)[0]
const money = async (tab: string) => (await root`select paid, reserved, available from private.tab_money(${tab})`)[0]
const marks = async (id: string) => Array.from(await root`select from_state, to_state, origin, reason from public.charge_events
  where charge_id = ${id} and reason = 'deadline'`)

describe('prazo de resolução manual', () => {
  it.each([
    ['Pix aguardando, 4 min depois de vencer', 'pix', 'waiting_pix', { created: 34, expired: 4 }, false],
    ['Pix aguardando, 6 min depois de vencer', 'pix', 'waiting_pix', { created: 36, expired: 6 }, true],
    ['Pix incerto antes de vencer, mesmo criado há 20 min', 'pix', 'uncertain', { created: 20, expired: -10 }, false],
    ['Pix incerto, 6 min depois de vencer', 'pix', 'uncertain', { created: 36, expired: 6 }, true],
    ['cartão incerto há 4 min', 'card', 'uncertain', { created: 4 }, false],
    ['cartão incerto há 6 min', 'card', 'uncertain', { created: 6 }, true],
    ['cartão em criação há 4 min', 'card', 'creating', { created: 4 }, false],
    ['cartão em criação há 6 min', 'card', 'creating', { created: 6 }, true],
    ['cartão em análise há 29 min', 'card', 'in_review', { created: 29 }, false],
    ['cartão em análise há 31 min', 'card', 'in_review', { created: 31 }, true],
  ] as const)('%s', async (_, kind, state, times, expected) => {
    const p = await place()
    const id = await charge(p, kind, state)
    await age(id, times)
    const before = await row(id)
    expect(await marked(p)).toEqual(expected ? [id] : [])
    // Prazo vencido não muda estado nem libera valor.
    expect(await row(id)).toEqual(before)
    expect(await money(p.tabId)).toMatchObject({ paid: 0, reserved: 4000, available: 0 })
  })

  it('consultar de novo não reinicia o prazo', async () => {
    const p = await place()
    const id = await charge(p, 'card', 'uncertain')
    await age(id, { created: 6 })
    await getDb().execute(sql`select * from private.claim_unresolved(${p.id}::uuid, null, null, false, 5)`)
    await getDb().execute(sql`select private.charge_checked(${id}, true, null)`)
    await move(id, 'uncertain')
    expect(await marked(p)).toEqual([id])
  })

  it('cartão incerto que passa a em análise usa o limite de 30 min, com 1 registro só da marca', async () => {
    const p = await place()
    const id = await charge(p, 'card', 'uncertain')
    await age(id, { created: 10 })
    expect(await marked(p)).toEqual([id])
    await root`update public.online_charges set state = 'in_review' where id = ${id}`
    expect(await marked(p)).toEqual([])
    await age(id, { created: 31 })
    expect(await marked(p)).toEqual([id])
    expect(await marks(id)).toHaveLength(1)
  })

  it('grava 1 registro na primeira vez em que a marca é observada, inclusive com leituras simultâneas', async () => {
    const p = await place()
    const id = await charge(p, 'card', 'uncertain')
    expect(await marked(p)).toEqual([])
    expect(await marks(id)).toEqual([])
    await age(id, { created: 6 })
    await Promise.all(Array.from({ length: 5 }, () => marked(p)))
    await marked(p)
    expect(await marks(id)).toEqual([{ from_state: 'uncertain', to_state: 'uncertain', origin: 'screen', reason: 'deadline' }])
  })

  it('vale sem chave de acesso válida', async () => {
    const p = await place()
    const id = await charge(p, 'card', 'uncertain')
    await age(id, { created: 6 })
    await root`delete from public.payment_accounts where establishment_id = ${p.id}`
    expect(await marked(p)).toEqual([id])
  })

  it.each(['partially_refunded', 'charged_back'])('%s sem pagamento marca na hora, sem esperar prazo', async (reason) => {
    const p = await place()
    const id = await start(p, 'pix')
    await move(id, 'uncertain', reason)
    expect(await cases(p.owner, p.id)).toEqual([expect.objectContaining({ charge_id: id, mark: reason })])
    // O registro da marca já foi gravado na transição.
    expect(await marks(id)).toEqual([])
  })

  it('a marca sai quando a cobrança é resolvida por prova', async () => {
    const p = await place()
    const id = await start(p, 'card')
    await move(id, 'uncertain', 'charged_back')
    await age(id, { created: 6 })
    await move(id, 'refused')
    expect(await marked(p)).toEqual([])
  })

  it('a lista traz valor, comanda, data, tentativas, estado, motivo e histórico', async () => {
    const p = await place()
    const first = await charge(p, 'card', 'uncertain')
    await move(first, 'refused')
    const id = await charge(p, 'card', 'uncertain')
    await age(id, { created: 6 })
    const [only, ...rest] = await cases(p.owner, p.id)
    expect(rest).toEqual([])
    expect(only).toMatchObject({ charge_id: id, tab_id: p.tabId, spot: 'Mesa 1 (Areia)', cents: 4000, kind: 'card', state: 'uncertain', mark: 'deadline', attempts: 2 })
    expect(Number.isNaN(new Date(only.created_at).getTime())).toBe(false)
    expect(only.history.map((h) => [h.from, h.to, h.origin, h.reason])).toEqual([
      [null, 'creating', 'send', null], ['creating', 'uncertain', 'screen', null], ['uncertain', 'uncertain', 'screen', 'deadline']])
  })

  it('só dono e gerente do próprio estabelecimento veem os casos', async () => {
    const [p, other] = [await place(), await place()]
    const id = await charge(p, 'card', 'uncertain')
    await age(id, { created: 6 })
    for (const role of ['cashier', 'waiter', 'kitchen', 'bar', 'courier'] as const) {
      expect(await cases(await member(p.id, role), p.id)).toEqual([])
    }
    expect(await cases(other.owner, p.id)).toEqual([])
    expect(await cases(other.owner, other.id)).toEqual([])
    // Quem não pode ver também não grava a marca.
    expect(await marks(id)).toEqual([])
    expect((await cases(await member(p.id, 'manager'), p.id)).map((c) => c.charge_id)).toEqual([id])
  })

  it('claim_now ignora o intervalo progressivo, mas respeita 6 s e Retry-After', async () => {
    const p = await place()
    const id = await charge(p, 'card', 'uncertain')
    const claim = async () => (await asUser(p.owner, sql`select * from public.claim_now(${p.id}::uuid, ${id}::uuid)`)).map((c) => c.id)
    const since = (seconds: number) => root`update public.online_charges set created_at = now() - interval '1 day',
      checked_at = now() - make_interval(secs => ${seconds}) where id = ${id}`
    await since(5)
    expect(await claim()).toEqual([])
    await since(7)
    expect(await claim()).toEqual([id])
    expect(await claim()).toEqual([])
    await since(60)
    await root`update public.online_charges set retry_at = now() + interval '1 minute' where id = ${id}`
    expect(await claim()).toEqual([])
    // A consulta pedida também observa a marca.
    expect(await marks(id)).toEqual([{ from_state: 'uncertain', to_state: 'uncertain', origin: 'on_demand', reason: 'deadline' }])
  })

  it('claim_now recusa outro papel e não devolve cobrança de outro estabelecimento', async () => {
    const [p, other] = [await place(), await place()]
    const id = await charge(p, 'card', 'uncertain')
    const claim = (user: string, est: string, target: string | null) => asUser(user, sql`select * from public.claim_now(${est}::uuid, ${target}::uuid)`)
    for (const user of [await member(p.id, 'cashier'), await member(p.id, 'waiter'), other.owner]) {
      expect(await errorCode(claim(user, p.id, null))).toBe('42501')
    }
    expect(await claim(other.owner, other.id, id)).toEqual([])
    expect((await root`select checked_at from public.online_charges where id = ${id}`)[0].checked_at).toBeNull()
  })

  it('as funções internas não são executadas pela aplicação', async () => {
    const p = await place()
    const id = await charge(p, 'card', 'uncertain')
    for (const query of [sql`select private.needs_decision(${id})`, sql`select private.observe_marks(${p.id}::uuid, null, 'screen')`]) {
      expect(await errorCode(asUser(p.owner, query))).toBe('42501')
      expect(await errorCode(getDb().execute(query))).toBe('42501')
    }
    expect(await errorCode(getDb().execute(sql`select * from public.payment_cases(${p.id}::uuid)`))).toBe('42501')
    expect(await errorCode(getDb().execute(sql`select * from public.claim_now(${p.id}::uuid, null)`))).toBe('42501')
  })
})

describe('aviso de cobrança a resolver', () => {
  type Feed = { rev: string; alerts: string[] }
  const feed = async (user: string, est: string) => (await asUser(user, sql`select public.staff_feed(${est}::uuid) as r`))[0].r as Feed
  const warned = async (user: string, est: string) => (await feed(user, est)).alerts.filter((a) => a.startsWith('resolver:'))

  it('dono e gerente recebem 1 chave estável por cobrança, que some ao resolver', async () => {
    const p = await place()
    const manager = await member(p.id, 'manager')
    const id = await charge(p, 'card', 'uncertain')
    const before = await feed(p.owner, p.id)
    expect(before.alerts.filter((a) => a.startsWith('resolver:'))).toEqual([])
    await age(id, { created: 6 })
    // Vencer o prazo muda `rev`, e a tela aberta se atualiza.
    const after = await feed(p.owner, p.id)
    expect(after.rev).not.toBe(before.rev)
    for (const user of [p.owner, p.owner, manager]) expect(await warned(user, p.id)).toEqual([`resolver:${id}`])
    await move(id, 'uncertain')
    expect(await warned(p.owner, p.id)).toEqual([`resolver:${id}`])
    await move(id, 'refused')
    expect(await warned(p.owner, p.id)).toEqual([])
    expect((await feed(p.owner, p.id)).rev).not.toBe(after.rev)
  })

  it('caixa, garçom, entregador, cozinha, bar e outro estabelecimento não recebem', async () => {
    const [p, other] = [await place(), await place()]
    const id = await charge(p, 'card', 'uncertain')
    const staff = await Promise.all((['cashier', 'waiter', 'courier', 'kitchen', 'bar'] as const).map((role) => member(p.id, role)))
    const revs = await Promise.all(staff.map(async (user) => (await feed(user, p.id)).rev))
    await age(id, { created: 6 })
    for (const [i, user] of staff.entries()) {
      expect(await warned(user, p.id)).toEqual([])
      expect((await feed(user, p.id)).rev).toBe(revs[i])
    }
    expect(await warned(other.owner, other.id)).toEqual([])
    expect(await feed(other.owner, p.id)).toBeNull()
  })

  it('os valores da comanda do caso só saem para dono e gerente', async () => {
    const [p, other] = [await place(), await place()]
    const id = await charge(p, 'card', 'uncertain')
    await age(id, { created: 6 })
    const values = (user: string, est: string) => asUser(user, sql`select * from public.payment_case_values(${est}::uuid)`)
    expect(await values(p.owner, p.id)).toEqual([{ charge_id: id, total: 4000, paid: 0, reserved: 4000, in_review: false }])
    expect(await values(await member(p.id, 'cashier'), p.id)).toEqual([])
    expect(await values(other.owner, p.id)).toEqual([])
    // Análise já confirmada continua valendo mesmo que o estado atual seja incerto.
    await root`update public.online_charges set confirmed_state = 'in_review' where id = ${id}`
    expect((await values(p.owner, p.id))[0].in_review).toBe(true)
  })
})

describe('conciliar agora', () => {
  let mp: Awaited<ReturnType<typeof fakeMercadoPago>>
  beforeAll(async () => {
    mp = await fakeMercadoPago()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  beforeEach(() => {
    Object.assign(mp.state, { card: 'paid', send: [], search: [], delay: 0, emptySearch: false })
    mp.requests.length = 0
  })
  afterAll(async () => {
    vi.restoreAllMocks()
    await mp.close()
  })

  const request = (est: string, body: unknown, headers: Record<string, string> = {}) =>
    POST(new NextRequest(`http://praia.test/e/${est}/pagamentos/acao`, {
      method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { origin: 'http://praia.test', host: 'praia.test', 'content-type': 'application/json', ...headers },
    }), { params: Promise.resolve({ establishmentId: est }) })
  async function act(user: string, est: string, body: unknown = { kind: 'reconcile' }) {
    next.user = { id: user }
    const response = await request(est, body)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    return await response.json() as Record<string, unknown>
  }

  /** Cartão cobrado no Mercado Pago, sem resposta para o app. */
  async function lost() {
    const p = await place()
    mp.state.card = 'lost'
    const body = { kind: 'card', parts: 1, cents: 4000, token: 'tok_teste_123', method: 'master', type: 'credit_card', document: { type: 'CPF', number: '12345678909' } }
    expect((await startPayment(p.hash, body)).result).toBe('unknown')
    mp.state.card = 'paid'
    const [{ id: chargeId }] = await root`select id from public.online_charges where tab_id = ${p.tabId}`
    mp.requests.length = 0
    return { ...p, chargeId: chargeId as string, order: mp.orders[mp.orders.length - 1] }
  }
  const paid = async (tab: string) => Array.from(await root`select amount_cents from public.payments where tab_id = ${tab}`).map((r) => r.amount_cents as number)
  const transitions = async (id: string) => Array.from(await root`select to_state from public.charge_events where charge_id = ${id} order by id`)
    .map((r) => r.to_state as string)
  const searches = () => mp.requests.filter((r) => r.method === 'GET').length

  it('consulta as pendências do estabelecimento sem esperar o intervalo e diz o que aconteceu', async () => {
    const p = await lost()
    await age(p.chargeId, { created: 60 * 24 })
    await root`update public.online_charges set checked_at = now() - interval '7 seconds' where id = ${p.chargeId}`
    const outside = vi.spyOn(globalThis, 'fetch')
    expect(await act(p.owner, p.id)).toEqual({ result: 'ok', checked: 1, resolved: 1, failed: 0 })
    // Só o Mercado Pago é chamado: nada de agendamento da Vercel.
    expect(outside.mock.calls.map(([url]) => new URL(String(url)).host)).toEqual([new URL(process.env.MP_API_URL!).host])
    outside.mockRestore()
    expect(await paid(p.tabId)).toEqual([4000])
    expect(await row(p.chargeId)).toMatchObject({ status: 'paid', state: 'approved' })
    expect((await root`select origin from public.charge_events where charge_id = ${p.chargeId} and to_state = 'approved'`)[0].origin).toBe('on_demand')
  })

  it('o gerente pode escolher uma cobrança só', async () => {
    const p = await lost()
    const manager = await member(p.id, 'manager')
    expect(await act(manager, p.id, { kind: 'reconcile', id: randomUUID() })).toEqual({ result: 'ok', checked: 0, resolved: 0, failed: 0 })
    expect(searches()).toBe(0)
    expect(await act(manager, p.id, { kind: 'reconcile', id: p.chargeId })).toEqual({ result: 'ok', checked: 1, resolved: 1, failed: 0 })
  })

  it('busca sem resultado conta como consultada, não como resolvida', async () => {
    const p = await lost()
    mp.state.emptySearch = true
    expect(await act(p.owner, p.id)).toEqual({ result: 'ok', checked: 1, resolved: 0, failed: 0 })
    expect(await row(p.chargeId)).toMatchObject({ status: 'creating', state: 'uncertain' })
  })

  it('falha não muda estado nem reserva, e Retry-After é respeitado', async () => {
    const p = await lost()
    mp.state.search = [{ status: 429, retryAfter: 120 }]
    expect(await act(p.owner, p.id)).toEqual({ result: 'ok', checked: 1, resolved: 0, failed: 1 })
    expect(await row(p.chargeId)).toMatchObject({ status: 'creating', state: 'uncertain' })
    expect(await money(p.tabId)).toMatchObject({ paid: 0, reserved: 4000 })
    await root`update public.online_charges set checked_at = now() - interval '1 minute' where id = ${p.chargeId}`
    expect(await act(p.owner, p.id)).toEqual({ result: 'ok', checked: 0, resolved: 0, failed: 0 })
    expect(searches()).toBe(1)
  })

  it('sem chave de acesso legível, a cobrança conta como falha', async () => {
    const p = await lost()
    await root`update public.payment_accounts set access_token = 'ilegivel' where establishment_id = ${p.id}`
    expect(await act(p.owner, p.id)).toEqual({ result: 'ok', checked: 1, resolved: 0, failed: 1 })
    expect(searches()).toBe(0)
    expect(await row(p.chargeId)).toMatchObject({ status: 'creating', state: 'uncertain' })
  })

  it('toques repetidos, inclusive simultâneos, não geram consultas extras', async () => {
    const p = await lost()
    mp.state.emptySearch = true
    const answers = await Promise.all(Array.from({ length: 5 }, () => act(p.owner, p.id)))
    answers.push(await act(p.owner, p.id))
    expect(answers.map((a) => a.checked as number).reduce((a, b) => a + b)).toBe(1)
    expect(searches()).toBe(1)
  })

  it('pedido simultâneo à tela deixa 1 pagamento e 1 registro por transição', async () => {
    const p = await lost()
    mp.state.delay = 200
    await Promise.all([act(p.owner, p.id), reconcile({ hash: p.hash }), reconcile({ establishmentId: p.id }), act(p.owner, p.id)])
    expect(await paid(p.tabId)).toEqual([4000])
    expect(searches()).toBe(1)
    expect(await transitions(p.chargeId)).toEqual(['creating', 'uncertain', 'approved'])
  })

  it('outro papel recebe forbidden e nada é consultado', async () => {
    const [p, other] = [await lost(), await place()]
    for (const user of [await member(p.id, 'cashier'), await member(p.id, 'waiter'), await member(p.id, 'kitchen'),
      await member(p.id, 'bar'), await member(p.id, 'courier'), other.owner]) {
      expect(await act(user, p.id)).toEqual({ result: 'forbidden' })
    }
    expect(mp.requests).toEqual([])
  })

  it('cobrança de outro estabelecimento não é consultada nem revelada', async () => {
    const [p, other] = [await lost(), await place()]
    expect(await act(other.owner, other.id, { kind: 'reconcile', id: p.chargeId })).toEqual({ result: 'ok', checked: 0, resolved: 0, failed: 0 })
    expect(mp.requests).toEqual([])
    expect(await row(p.chargeId)).toMatchObject({ status: 'creating', state: 'uncertain' })
  })

  it('recusa outra origem, falta de sessão e corpo inválido', async () => {
    const p = await lost()
    next.user = { id: p.owner }
    expect((await request(p.id, { kind: 'reconcile' }, { origin: 'http://outro.test' })).status).toBe(403)
    next.user = null
    expect((await request(p.id, { kind: 'reconcile' })).status).toBe(401)
    for (const body of ['{', {}, { kind: 'apagar' }, { kind: 'reconcile', id: '1' }, { kind: 'reconcile', extra: true },
      { kind: 'reconcile', id: 'x'.repeat(6000) }]) {
      expect(await act(p.owner, p.id, body)).toEqual({ result: 'bad' })
    }
    expect(await act(p.owner, 'nao-e-uuid')).toEqual({ result: 'bad' })
    expect(mp.requests).toEqual([])
  })
})
