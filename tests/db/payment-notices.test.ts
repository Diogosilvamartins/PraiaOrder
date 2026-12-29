/**
 * Avisos do Mercado Pago (SPEC pagamentos-duplicados-mercado-pago, RF-21).
 * Registro dos autênticos e contador dos recusados, pelas funções do banco chamadas como a aplicação chama (T62).
 * Rota do webhook (T63), contra o Mercado Pago de teste, com o `after` do Next e o aviso no celular trocados.
 */
import { createHmac, randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/db/client'
import { saveAccount } from '@/features/online-payment/account'
import { reconcile, startPayment } from '@/features/online-payment/charges'
import { moneyAct } from '@/features/online-payment/resolve'
import { runSchedule } from '@/features/online-payment/schedule'
import { middleware } from '@/middleware'
import { fakeMercadoPago, type FakeOrder } from '../fake-mercado-pago'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, root } from './helpers'

const next = vi.hoisted(() => ({ later: [] as (() => unknown)[], notified: [] as unknown[] }))
vi.mock('next/server', async (original) => ({
  ...await original<typeof import('next/server')>(), after: (task: () => unknown) => { next.later.push(task) },
}))
vi.mock('@/features/push/push', () => ({ notify: async (where: unknown) => { next.notified.push(where) } }))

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
  return { id, owner, hash, mpUser }
}
type Place = Awaited<ReturnType<typeof place>>

/** Cobrança sem resposta e já fora dos 60 s do envio: elegível. */
async function charge(p: Place, kind: 'pix' | 'card' = 'card') {
  const [row] = await getDb().execute(sql`select private.start_charge(${p.hash}, 1, ${kind}, null::uuid, 4000::integer) as r`)
  const { id } = row.r as { id: string }
  await getDb().execute(sql`select private.move_charge(${id}, 'uncertain', 'screen')`)
  await age(id, 2)
  return id
}

/** Há quantos minutos a cobrança foi criada. */
const age = (id: string, minutes: number) => root`update public.online_charges set
  created_at = now() - make_interval(mins => ${minutes}), state_at = now() - make_interval(mins => ${minutes}) where id = ${id}`
/** Há quantos minutos foi consultada pela última vez. */
const checkedAgo = (id: string, minutes: number) => root`update public.online_charges set
  checked_at = now() - make_interval(mins => ${minutes}) where id = ${id}`

const clean = async () => {
  await root`delete from private.payment_notices`
  await root`delete from private.webhook_rejects`
}
beforeEach(async () => {
  await clean()
  // O agendador é global: o que outros testes deixaram no banco local sai do caminho, e a trava começa solta.
  await root`update public.online_charges set checked_at = now() + interval '100 years'
    where status in ('creating', 'pending') or state = 'not_charged' or (status = 'ended' and state is null)`
  await root`update private.reconcile_lock set expires_at = '-infinity'`
})
afterEach(clean)
afterAll(async () => { await root`update private.reconcile_lock set expires_at = '-infinity'` })

const save = async (order: string | null, reference: string | null, account: string | null) => Array.from(await getDb().execute(sql`
  select * from private.save_notice(${order}, ${reference}, ${account})`)) as { charge_id: string; establishment_id: string }[]
const notices = async () => Array.from(await root`select * from private.payment_notices order by id`)
const claimOne = async (establishment: string, id: string | null = null) => Array.from(await getDb().execute(sql`
  select id from private.claim_unresolved(${establishment}::uuid, null, ${id}::uuid, false, 20)`), (r) => r.id as string)
const checked = (id: string, ok: boolean) => getDb().execute(sql`select private.charge_checked(${id}, ${ok}, null::integer)`)
const batch = async () => {
  const [{ r: run }] = await getDb().execute(sql`select private.begin_run(null, 15, 120) as r`)
  const rows = Array.from(await getDb().execute(sql`select id from private.claim_batch(${run}::bigint, 100)`), (r) => r.id as string)
  await getDb().execute(sql`select private.end_run(${run}::bigint, true, ${rows.length}::integer, 0, 0)`)
  return rows
}
const move = (id: string, state: string, origin = 'screen') => getDb().execute(sql`
  select private.move_charge(${id}, ${state}, ${origin}, ${origin === 'manual' ? 'decision' : null})`)
const count = async (quantity: number) => (await getDb().execute(sql`select private.count_rejects(${quantity}::integer) as r`))[0].r as boolean

/** Cobrança aprovada há mais de 30 dias, consultada há 1 min: só um aviso a traz de volta. */
async function oldApproved(mpUser = '9001') {
  const p = await place(mpUser)
  const id = await charge(p)
  await move(id, 'approved')
  await age(id, 40 * 1440)
  await checkedAgo(id, 1)
  return { p, id }
}

describe('registro do aviso autêntico', () => {
  it('cobrança aprovada sem aviso não entra no lote; com aviso, entra', async () => {
    const { p, id } = await oldApproved()
    await root`update public.online_charges set checked_at = null where id = ${id}`
    expect(await batch()).toEqual([])
    expect(await claimOne(p.id)).toEqual([])
    expect(await save('ORD1', id, '9001')).toEqual([{ charge_id: id, establishment_id: p.id }])
    expect(await batch()).toEqual([id])
  })

  it('"não cobrado" há mais de 30 dias volta a ser consultada pelo aviso', async () => {
    const p = await place()
    const id = await charge(p)
    await move(id, 'not_charged', 'manual')
    await root`update public.online_charges set state_at = now() - interval '31 days', created_at = now() - interval '31 days' where id = ${id}`
    expect(await batch()).toEqual([])
    await save('ORD1', id, '9001')
    expect(await claimOne(p.id, id)).toEqual([id])
  })

  it('repetido deixa 1 pendente, e a consulta respondida o encerra', async () => {
    const { p, id } = await oldApproved()
    await Promise.all(Array.from({ length: 6 }, () => save('ORD1', id, '9001')))
    expect(await notices()).toHaveLength(1)
    expect(await claimOne(p.id)).toEqual([id])
    await checked(id, true)
    expect((await notices())[0].processed_at).not.toBeNull()
    await checkedAgo(id, 60)
    expect(await claimOne(p.id)).toEqual([])
    // Depois de encerrado, um novo aviso abre outro pendente.
    await save('ORD1', id, '9001')
    expect(await notices()).toHaveLength(2)
    expect(await claimOne(p.id)).toEqual([id])
  })

  it('fora de ordem: o que chega durante a consulta segue pendente', async () => {
    const { p, id } = await oldApproved()
    await save('ORD1', id, '9001')
    expect(await claimOne(p.id)).toEqual([id])
    await save('ORD1', id, '9001')
    await checked(id, true)
    expect((await notices()).map((n) => n.processed_at)).toEqual([null])
    // Vale o mínimo de 6 s entre consultas.
    expect(await claimOne(p.id)).toEqual([])
    await root`update public.online_charges set checked_at = now() - interval '7 seconds' where id = ${id}`
    await root`update private.payment_notices set received_at = now() - interval '1 second'`
    expect(await claimOne(p.id)).toEqual([id])
  })

  it('falha de consulta mantém o aviso pendente, e a nova tentativa segue o intervalo pela idade', async () => {
    const { p, id } = await oldApproved()
    await save('ORD1', id, '9001')
    expect(await claimOne(p.id)).toEqual([id])
    await checked(id, false)
    expect((await notices())[0].processed_at).toBeNull()
    // 40 dias de idade: 19 h entre tentativas.
    await checkedAgo(id, 60)
    await root`update private.payment_notices set received_at = now() - interval '2 hours'`
    expect(await claimOne(p.id)).toEqual([])
    await checkedAgo(id, 20 * 60)
    await root`update private.payment_notices set received_at = now() - interval '21 hours'`
    expect(await batch()).toEqual([id])
    await checked(id, true)
    expect((await notices())[0].processed_at).not.toBeNull()
  })

  it('conta de outro estabelecimento não produz efeito: fica sem cobrança, estabelecimento nem valor', async () => {
    const { p, id } = await oldApproved('9201')
    await place('9202')
    expect(await save('ORD1', id, '9202')).toEqual([])
    expect(await save('ORD2', id, null)).toEqual([])
    expect((await notices()).map((n) => [n.order_id, n.charge_id, n.establishment_id])).toEqual([['ORD1', null, null], ['ORD2', null, null]])
    expect(await claimOne(p.id)).toEqual([])
    expect(await batch()).toEqual([])
  })

  it('cobrança desconhecida fica gravada 1 vez por ordem e não muda nada', async () => {
    for (const reference of [randomUUID(), 'qualquer coisa', null, randomUUID()]) expect(await save('ORD9', reference, '9001')).toEqual([])
    expect(await save(null, null, null)).toEqual([])
    expect(await save(null, null, null)).toEqual([])
    expect((await notices()).map((n) => n.order_id)).toEqual(['ORD9', null])
    expect(Object.keys((await notices())[0]).sort())
      .toEqual(['charge_id', 'establishment_id', 'id', 'order_id', 'processed_at', 'received_at'])
  })
})

describe('contador de recusados', () => {
  it('não tem coluna para id, IP, corpo nem assinatura', async () => {
    const columns = await root`select column_name from information_schema.columns
      where table_schema = 'private' and table_name = 'webhook_rejects' order by column_name`
    expect(columns.map((c) => c.column_name)).toEqual(['at_least', 'rejected', 'window_start', 'writes'])
  })

  it('soma lotes numa linha só', async () => {
    expect(await count(3)).toBe(true)
    expect(await count(4)).toBe(true)
    const rows = await root`select rejected::integer, writes, at_least from private.webhook_rejects`
    expect(Array.from(rows)).toEqual([{ rejected: 7, writes: 2, at_least: false }])
  })

  it('para em 60 gravações por janela, mesmo com chamadas simultâneas, e marca a contagem como mínima', async () => {
    const results = await Promise.all(Array.from({ length: 100 }, () => count(2)))
    expect(results.filter(Boolean)).toHaveLength(59)
    const rows = await root`select rejected::integer, writes, at_least from private.webhook_rejects`
    expect(Array.from(rows)).toEqual([{ rejected: 120, writes: 60, at_least: true }])
  })
})

describe('acesso e contagens da Plataforma', () => {
  it('a equipe não chama as funções, e a aplicação não lê as tabelas', async () => {
    const owner = await member(await newEstablishment(), 'owner')
    for (const query of [
      sql`select * from private.save_notice('a', null, null)`,
      sql`select private.count_rejects(1)`,
      sql`select private.notice_pending(null::uuid)`,
      sql`select private.query_gap(null::uuid, null::timestamptz, null::timestamptz)`,
    ]) expect(await errorCode(asUser(owner, query))).toBe('42501')
    for (const table of ['payment_notices', 'webhook_rejects']) {
      expect(await errorCode(getDb().execute(sql.raw(`select * from private.${table}`)))).toBe('42501')
    }
  })

  it('o admin vê os recusados por janela e os sem cobrança; o dono não', async () => {
    const admin = await member(await newEstablishment(), 'owner')
    await root`insert into public.platform_admins (user_id) values (${admin})`
    await count(5)
    await save('ORD1', randomUUID(), '1')
    const [{ r }] = await asUser(admin, sql`select public.platform_payment_health() as r`)
    expect((r as { webhook: unknown }).webhook).toEqual({ rejects: [{ window: expect.any(String), count: 5, atLeast: false }], unmatched: 1 })
    const owner = await member(await newEstablishment(), 'owner')
    expect(await errorCode(asUser(owner, sql`select public.platform_payment_health()`))).toBe('42501')
  })
})

const SECRET = 'segredo-do-webhook-de-teste'
type Route = typeof import('@/app/mercado-pago/avisos/route')

/** `env()` guarda o resultado: cada ambiente diferente pede os módulos de novo. Zera também a soma em memória. */
async function loadRoute(secret: string | undefined = SECRET): Promise<Route> {
  vi.resetModules()
  vi.stubEnv('MP_WEBHOOK_SECRET', secret)
  const route = await import('@/app/mercado-pago/avisos/route')
  const { env } = await import('@/env')
  env()
  vi.unstubAllEnvs()
  return route
}

type Sent = { dataId?: string; reference?: string; account?: string; type?: string; body?: string; signature?: string | null }

function noticeRequest({ dataId = 'ORD1', reference, account = '9001', type = 'order', body, signature }: Sent) {
  const text = body ?? JSON.stringify({
    action: 'order.processed', type, user_id: account, live_mode: false,
    data: { id: dataId, external_reference: reference, status: 'processed' },
  })
  const ts = '1704908010', requestId = randomUUID()
  const v1 = createHmac('sha256', SECRET).update(`id:${dataId};request-id:${requestId};ts:${ts};`).digest('hex')
  const given = signature === undefined ? `ts=${ts},v1=${v1}` : signature
  return new NextRequest(`http://localhost:3000/mercado-pago/avisos?data.id=${dataId}&type=${type}`, {
    method: 'POST', body: text,
    headers: { 'x-request-id': requestId, ...(given !== null && { 'x-signature': given }) },
  })
}
const later = async () => { for (const task of next.later.splice(0)) await task() }
const rejects = async () => Array.from(await root`select rejected::integer, writes, at_least from private.webhook_rejects`)

describe('rota do webhook', () => {
  let fake: Awaited<ReturnType<typeof fakeMercadoPago>>
  let route: Route
  beforeAll(async () => { fake = await fakeMercadoPago() })
  afterAll(async () => { await fake.close() })
  beforeEach(async () => {
    fake.requests.length = 0
    fake.state.delay = 0
    fake.state.card = 'paid'
    next.later.length = next.notified.length = 0
    route = await loadRoute()
  })

  const send = (sent: Sent) => route.POST(noticeRequest(sent))

  /** Pix enviado e ainda não pago: a ordem existe no Mercado Pago de teste. */
  async function pix(mpUser = '9001') {
    const p = await place(mpUser)
    expect(await startPayment(p.hash, { kind: 'pix', parts: 1 })).toEqual({ result: 'ok' })
    const order = fake.orders.at(-1) as FakeOrder
    fake.requests.length = 0
    return { p, order, id: order.external_reference }
  }
  const settled = async (id: string) => ({
    state: (await root`select state from public.online_charges where id = ${id}`)[0].state,
    payments: (await root`select count(*)::integer as n from public.payments where charge_id = ${id}`)[0].n,
    approvals: (await root`select origin from public.charge_events where charge_id = ${id} and to_state = 'approved'`).map((e) => e.origin),
  })

  it('não exige cookie: o Mercado Pago não tem sessão', () => {
    const response = middleware(new NextRequest('http://localhost:3000/mercado-pago/avisos', { method: 'POST' }))
    expect(response.headers.get('location')).toBeNull()
  })

  it('autêntico: grava, responde 200 sem corpo e consulta depois da resposta', async () => {
    const { p, order, id } = await pix()
    fake.pay(order)
    const response = await send({ dataId: order.id, reference: id })
    expect([response.status, await response.text()]).toEqual([200, ''])
    expect(await notices()).toMatchObject([{ charge_id: id, processed_at: null }])
    expect(fake.requests).toEqual([])
    await later()
    expect(fake.requests).toHaveLength(1)
    expect(await settled(id)).toEqual({ state: 'approved', payments: 1, approvals: ['webhook'] })
    expect((await notices())[0].processed_at).not.toBeNull()
    expect(next.notified).toEqual([{ establishmentId: p.id }])
  })

  it('a situação informada no corpo não é prova', async () => {
    const { order, id } = await pix()
    expect((await send({ dataId: order.id, reference: id })).status).toBe(200)
    await later()
    expect(await settled(id)).toMatchObject({ state: 'waiting_pix', payments: 0 })
  })

  it('repetido e fora de ordem dão o resultado de uma única consulta atual', async () => {
    const { order, id } = await pix()
    fake.pay(order)
    for (let i = 0; i < 3; i++) await send({ dataId: order.id, reference: id })
    await later()
    // Um aviso antigo, depois da aprovação.
    await checkedAgo(id, 1)
    await send({ dataId: order.id, reference: id, body: JSON.stringify({ type: 'order', action: 'order.action_required', user_id: 9001, data: { id: order.id, external_reference: id } }) })
    await later()
    expect(await settled(id)).toEqual({ state: 'approved', payments: 1, approvals: ['webhook'] })
  })

  it('cobrança desconhecida, outra conta, outro tópico e corpo ilegível respondem igual, sem consulta', async () => {
    const { order, id } = await pix()
    await place('9002')
    fake.pay(order)
    for (const sent of [{ reference: randomUUID() }, { reference: id, account: '9002' }, { reference: id, type: 'payment' }, { body: 'isto não é json' }]) {
      const response = await send({ dataId: order.id, ...sent })
      expect([response.status, await response.text()]).toEqual([200, ''])
    }
    await later()
    expect(fake.requests).toEqual([])
    expect(await settled(id)).toMatchObject({ state: 'waiting_pix', payments: 0 })
    expect((await notices()).map((n) => n.charge_id)).toEqual([null])
  })

  it('assinatura ausente, errada ou segredo não definido: 401, sem consulta nem registro individual', async () => {
    const { order, id } = await pix()
    fake.pay(order)
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const signature of [null, `ts=1,v1=${'0'.repeat(64)}`]) {
      const response = await send({ dataId: order.id, reference: id, signature })
      expect([response.status, await response.text()]).toEqual([401, ''])
    }
    await later()
    const unset = await loadRoute('')
    expect((await unset.POST(noticeRequest({ dataId: order.id, reference: id }))).status).toBe(401)
    await later()
    expect(fake.requests).toEqual([])
    expect(await notices()).toEqual([])
    expect(log.mock.calls).toEqual([
      ['Aviso do Mercado Pago recusado', 401, 2, { missing_signature: 1, mismatch: 1 }],
      ['Aviso do Mercado Pago recusado', 401, 1, { missing_secret: 1 }],
    ])
    expect(JSON.stringify(log.mock.calls)).not.toContain(order.id)
    log.mockRestore()
  })

  it('1.000 avisos inválidos deixam 1 linha, até 60 gravações e 1 linha de log', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const responses = await Promise.all(Array.from({ length: 1000 }, () => send({ signature: null })))
    expect(responses.every((r) => r.status === 401)).toBe(true)
    await later()
    expect(await rejects()).toEqual([{ rejected: 1000, writes: 1, at_least: false }])
    expect(log.mock.calls).toEqual([['Aviso do Mercado Pago recusado', 401, 1000, { missing_signature: 1000 }]])
    log.mockRestore()
  }, 60_000)

  it('espalhados no tempo, param em 60 gravações, e o app deixa de ir ao banco', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { countRejected } = await import('@/features/online-payment/webhook')
    for (let i = 0; i < 62; i++) await countRejected('missing_signature', 0)!()
    expect(await rejects()).toEqual([{ rejected: 60, writes: 60, at_least: true }])
    await root`delete from private.webhook_rejects`
    await countRejected('missing_signature', 0)!()
    expect(await rejects()).toEqual([])
    expect(log).toHaveBeenCalledTimes(1)
    log.mockRestore()
  })

  it('corpo acima do limite: 413, sem gravar', async () => {
    expect((await send({ body: JSON.stringify({ type: 'order', filler: 'x'.repeat(20_000) }) })).status).toBe(413)
    expect(await notices()).toEqual([])
  })

  it('falha antes de registrar: 500, para o Mercado Pago reenviar, sem o erro inteiro no log', async () => {
    const { order, id } = await pix()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await root`revoke execute on function private.save_notice(text, text, text) from app_server`
    try {
      expect((await send({ dataId: order.id, reference: id })).status).toBe(500)
    } finally {
      await root`grant execute on function private.save_notice(text, text, text) to app_server`
    }
    expect(log.mock.calls).toEqual([['Aviso do Mercado Pago não registrado', '42501']])
    log.mockRestore()
  })

  it('com a API parada, responde na hora, e a cobrança segue na conciliação', async () => {
    const { order, id } = await pix()
    fake.pay(order)
    fake.state.delay = 6_000
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const started = Date.now()
    expect((await send({ dataId: order.id, reference: id })).status).toBe(200)
    expect(Date.now() - started).toBeLessThan(3_000)
    await later()
    expect(await settled(id)).toMatchObject({ state: 'waiting_pix', payments: 0 })
    expect(await notices()).toMatchObject([{ processed_at: null }])
    log.mockRestore()
    fake.state.delay = 0
    await checkedAgo(id, 60)
    await runSchedule(null, 15)
    expect(await settled(id)).toEqual({ state: 'approved', payments: 1, approvals: ['scheduler'] })
    expect((await notices())[0].processed_at).not.toBeNull()
  })

  /** As 3 formas de saber do mesmo fato, ao mesmo tempo. */
  async function race(p: Awaited<ReturnType<typeof place>>, order: FakeOrder, id: string) {
    await root`update public.online_charges set checked_at = null where id = ${id}`
    await send({ dataId: order.id, reference: id })
    await Promise.all([later(), runSchedule(null, 15), reconcile({ establishmentId: p.id }),
      moneyAct(p.owner, p.id, { kind: 'reconcile', id })])
  }

  it('o mesmo crédito por webhook, agendador e tela gera 1 pagamento', async () => {
    const { p, order, id } = await pix()
    fake.pay(order)
    await race(p, order, id)
    expect(await settled(id)).toMatchObject({ state: 'approved', payments: 1, approvals: [expect.any(String)] })
  })

  it('contestação com valor divergente em consultas simultâneas preserva o pagamento', async () => {
    const { p, order, id } = await pix()
    fake.pay(order)
    await race(p, order, id)
    fake.dispute(order)
    order.total_amount = (Number(order.total_amount) + 1).toFixed(2)
    await race(p, order, id)
    expect(await settled(id)).toMatchObject({ state: 'approved', payments: 1 })
    const [row] = await root`select review_reason from public.online_charges where id = ${id}`
    expect(row.review_reason).toBe('dispute_unmatched')
    expect(await root`select 1 from public.charge_disputes where charge_id = ${id}`).toHaveLength(0)
  })

  it('a mesma contestação por webhook, agendador e tela gera 1 registro', async () => {
    const { p, order, id } = await pix()
    fake.pay(order)
    await race(p, order, id)
    // Aprovada há mais de 30 dias: só o aviso a traz de volta.
    await age(id, 40 * 1440)
    fake.dispute(order)
    await race(p, order, id)
    await race(p, order, id)
    expect(await settled(id)).toMatchObject({ state: 'disputed', payments: 1 })
    expect((await root`select count(*)::integer as n from public.charge_disputes where charge_id = ${id}`)[0].n).toBe(1)
    expect((await root`select count(*)::integer as n from public.charge_events where charge_id = ${id} and to_state = 'disputed'`)[0].n).toBe(1)
  })
})
