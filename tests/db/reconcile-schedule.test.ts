/**
 * Agendamento global da conciliação (SPEC pagamentos-duplicados-mercado-pago).
 * Trava, `ce-id` e rodízio (T25), pelas funções do banco, chamadas como a aplicação chama.
 * Rota do agendador (T26), contra o Mercado Pago de teste, com o `after` do Next e o aviso no celular trocados.
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/db/client'
import { saveAccount } from '@/features/online-payment/account'
import { startPayment } from '@/features/online-payment/charges'
import { runSchedule } from '@/features/online-payment/schedule'
import { middleware } from '@/middleware'
import { fakeMercadoPago } from '../fake-mercado-pago'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, root } from './helpers'

const next = vi.hoisted(() => ({ later: [] as (() => unknown)[], notified: [] as unknown[] }))
vi.mock('next/server', async (original) => ({
  ...await original<typeof import('next/server')>(), after: (task: () => unknown) => { next.later.push(task) },
}))
vi.mock('@/features/push/push', () => ({ notify: async (where: unknown) => { next.notified.push(where) } }))

const SECRET = 'segredo-do-agendador-de-teste'
type Route = typeof import('@/app/mercado-pago/conciliar/route')

/** `env()` guarda o resultado: cada ambiente diferente pede os módulos de novo. */
async function loadRoute(vars: Record<string, string>): Promise<Route> {
  vi.resetModules()
  for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value)
  const route = await import('@/app/mercado-pago/conciliar/route')
  const { env } = await import('@/env')
  env()
  vi.unstubAllEnvs()
  return route
}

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

/** Cópias da cobrança no mesmo estabelecimento, para encher o lote. */
const copies = async (id: string, n: number) => Array.from(await root`
  insert into public.online_charges select (jsonb_populate_record(c, jsonb_build_object('id', gen_random_uuid()))).*
  from public.online_charges c, generate_series(1, ${n}) where c.id = ${id} returning id`, (r) => r.id as string)

/** Há quantos minutos a cobrança foi criada. */
const age = (id: string, minutes: number) => root`update public.online_charges set
  created_at = now() - make_interval(mins => ${minutes}), state_at = now() - make_interval(mins => ${minutes}) where id = ${id}`
/** Há quantos minutos foi consultada pela última vez. */
const checkedAgo = (id: string, minutes: number) => root`update public.online_charges set
  checked_at = now() - make_interval(mins => ${minutes}) where id = ${id}`

const begin = async (external: string | null = null, everyMinutes: number | null = 15, lease = 120) => {
  const [row] = await getDb().execute(sql`select private.begin_run(${external}, ${everyMinutes}::integer, ${lease}::integer) as r`)
  return row.r === null ? null : Number(row.r)
}
type Claimed = { id: string; establishment_id: string; mp_user_id: string; state: string }
const claim = async (run: number, batch = 100) => Array.from(await getDb().execute(sql`
  select * from private.claim_batch(${run}::bigint, ${batch}::integer)`)) as unknown as Claimed[]
const end = (run: number, ok = true, counts = [0, 0, 0]) =>
  getDb().execute(sql`select private.end_run(${run}::bigint, ${ok}, ${counts[0]}::integer, ${counts[1]}::integer, ${counts[2]}::integer)`)
/** Uma execução inteira, sem o Mercado Pago: devolve o que ela separou. */
async function batchOnce(batch = 100, everyMinutes = 15) {
  const run = (await begin(null, everyMinutes))!
  const claimed = await claim(run, batch)
  await end(run, true, [claimed.length, 0, 0])
  return claimed.map((c) => c.id)
}
const runRow = async (run: number) => (await root`select * from private.reconcile_runs where id = ${run}`)[0]

/** O agendador é global: o que outros testes deixaram no banco local sai do caminho, e a trava começa solta. */
beforeEach(async () => {
  await root`update public.online_charges set checked_at = now() + interval '100 years'
    where status in ('creating', 'pending', 'paid') or state = 'not_charged' or (status = 'ended' and state is null)`
  await root`update private.reconcile_lock set expires_at = '-infinity'`
  next.later.length = next.notified.length = 0
})
afterAll(async () => {
  await root`update private.reconcile_lock set expires_at = '-infinity'`
})

describe('trava da execução', () => {
  it('uma execução que começa com outra em andamento não entra', async () => {
    const run = await begin()
    expect(run).not.toBeNull()
    expect(await begin()).toBeNull()
    await end(run!)
    expect(await begin()).not.toBeNull()
  })

  it('de várias simultâneas, só 1 entra', async () => {
    const runs = await Promise.all(Array.from({ length: 8 }, () => begin()))
    expect(runs.filter((r) => r !== null)).toHaveLength(1)
  })

  it('se a anterior cair, a trava vence sozinha, e a atrasada não separa nem solta nada', async () => {
    const p = await place()
    const id = await charge(p)
    const dead = (await begin(null, 15, 120))!
    await root`update private.reconcile_lock set expires_at = now() - interval '1 second'`
    const next = (await begin())!
    expect(next).not.toBeNull()
    expect(await claim(dead)).toEqual([])
    await end(dead, false)
    expect(await begin()).toBeNull()
    expect((await claim(next)).map((c) => c.id)).toEqual([id])
  })

  it('o mesmo id da execução não refaz o lote, mesmo depois de terminada', async () => {
    const external = `ce-${randomUUID()}`
    const run = (await begin(external))!
    await end(run)
    expect(await begin(external)).toBeNull()
    expect(await begin(`ce-${randomUUID()}`)).not.toBeNull()
  })

  it('guarda início, fim, resultado, contagens, frequência informada e o que ficou para a próxima', async () => {
    const p = await place()
    const id = await charge(p)
    await copies(id, 2)
    const run = (await begin('ce-' + randomUUID(), 5))!
    expect(await runRow(run)).toMatchObject({ finished_at: null, result: null, every_minutes: 5 })
    expect(await claim(run, 1)).toHaveLength(1)
    await end(run, true, [1, 1, 0])
    const row = await runRow(run)
    expect(row).toMatchObject({ result: 'ok', checked: 1, changed: 1, failed: 0, remaining: 2 })
    expect(row.finished_at.getTime()).toBeGreaterThanOrEqual(row.started_at.getTime())
    const broken = (await begin(null, null))!
    await end(broken, false, [0, 0, 3])
    expect(await runRow(broken)).toMatchObject({ result: 'failed', failed: 3, every_minutes: null })
  })
})

describe('lote da execução', () => {
  it('cada cobrança vai com a conta do próprio estabelecimento, inclusive do suspenso', async () => {
    const [a, b] = [await place('9101'), await place('9102')]
    const [first, second] = [await charge(a), await charge(b)]
    await root`update public.establishments set status = 'suspended' where id = ${b.id}`
    const run = (await begin())!
    const claimed = await claim(run)
    expect(claimed).toHaveLength(2)
    expect(claimed).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first, establishment_id: a.id, mp_user_id: '9101', state: 'uncertain' }),
      expect.objectContaining({ id: second, establishment_id: b.id, mp_user_id: '9102', state: 'uncertain' }),
    ]))
  })

  it('um estabelecimento com muitas pendências não impede os outros', async () => {
    const [busy, quiet] = [await place(), await place()]
    const many = await charge(busy)
    const all = [many, ...await copies(many, 11)]
    const one = await charge(quiet)
    const claimed = await batchOnce(4)
    expect(claimed).toHaveLength(4)
    expect(claimed).toContain(one)
    expect(claimed.filter((id) => all.includes(id))).toHaveLength(3)
  })

  it('o que não coube fica para a próxima, começando pelas consultadas há mais tempo', async () => {
    const p = await place()
    const id = await charge(p)
    const [second, third] = await copies(id, 2)
    await checkedAgo(id, 10)
    await checkedAgo(second, 30)
    await checkedAgo(third, 20)
    expect((await batchOnce(2)).sort()).toEqual([second, third].sort())
    expect(await batchOnce(2)).toEqual([id])
  })

  it('a mesma execução não separa 2 vezes a mesma cobrança', async () => {
    const p = await place()
    const id = await charge(p)
    const run = (await begin())!
    expect(await claim(run)).toHaveLength(1)
    await root`update private.reconcile_runs set started_at = started_at - interval '1 minute' where id = ${run}`
    await root`update public.online_charges set checked_at = checked_at - interval '30 seconds' where id = ${id}`
    expect(await claim(run)).toEqual([])
  })

  it('entra "não cobrado" de até 30 dias, e só', async () => {
    const [recent, old] = [await place(), await place()]
    const [a, b] = [await charge(recent), await charge(old)]
    for (const id of [a, b]) await getDb().execute(sql`select private.move_charge(${id}, 'not_charged', 'manual', 'decision')`)
    await root`update public.online_charges set state_at = now() - interval '29 days', created_at = now() - interval '29 days' where id = ${a}`
    await root`update public.online_charges set state_at = now() - interval '31 days', created_at = now() - interval '31 days' where id = ${b}`
    expect(await batchOnce()).toEqual([a])
  })

  it('não entra o que está em envio, resolvido, sob Retry-After ou de conta que não está conectada', async () => {
    const places = [await place(), await place(), await place(), await place()]
    const [sending, done, limited, orphan] = await Promise.all(places.map((p) => charge(p)))
    await root`update public.online_charges set state = 'creating', state_at = now() where id = ${sending}`
    await getDb().execute(sql`select private.move_charge(${done}, 'refused', 'screen')`)
    await root`update public.online_charges set retry_at = now() + interval '1 hour' where id = ${limited}`
    await root`delete from public.payment_accounts where establishment_id = ${places[3].id}`
    expect(await batchOnce()).toEqual([])
    expect(orphan).toBeTruthy()
  })

  it.each([5, 15, 1440])('execuções a cada %i min respeitam o intervalo pela idade', async (every) => {
    const p = await place()
    // 2 dias de idade: intervalo de 57,6 min.
    const id = await charge(p)
    await age(id, 2 * 1440)
    expect(await batchOnce(100, every)).toEqual([id])
    expect(await batchOnce(100, every)).toEqual([])
    await checkedAgo(id, every)
    expect(await batchOnce(100, every)).toEqual(every > 57 ? [id] : [])
  })
})

describe('acesso às funções do agendador', () => {
  it('a equipe não chama nenhuma, e a aplicação não lê as tabelas', async () => {
    const owner = await member(await newEstablishment(), 'owner')
    for (const query of [
      sql`select private.begin_run(null, 15, 120)`,
      sql`select * from private.claim_batch(1, 10)`,
      sql`select * from private.claim_paid_recheck(1, 10)`,
      sql`select private.end_run(1, true, 0, 0, 0)`,
      sql`select private.batch_due(null::public.online_charges)`,
    ]) expect(await errorCode(asUser(owner, query))).toBe('42501')
    expect(await errorCode(getDb().execute(sql`select private.batch_due(null::public.online_charges)`))).toBe('42501')
    for (const table of ['reconcile_runs', 'reconcile_lock']) {
      expect(await errorCode(getDb().execute(sql.raw(`select * from private.${table}`)))).toBe('42501')
    }
  })
})

describe('rota do agendador', () => {
  let fake: Awaited<ReturnType<typeof fakeMercadoPago>>
  let route: Route
  beforeAll(async () => {
    fake = await fakeMercadoPago()
    route = await loadRoute({ CRON_SECRET: SECRET })
  })
  afterAll(async () => { await fake.close() })
  beforeEach(() => {
    fake.requests.length = 0
    fake.state.delay = 0
  })

  const request = (headers: Record<string, string> = { authorization: `Bearer ${SECRET}` }, method = 'GET') =>
    new NextRequest('http://localhost:3000/mercado-pago/conciliar', { method, headers })
  const call = async (headers?: Record<string, string>, method: 'GET' | 'POST' = 'GET') => {
    const response = await route[method](request(headers, method))
    return { status: response.status, cache: response.headers.get('cache-control'), text: await response.text() }
  }
  const counts = async (headers?: Record<string, string>) => JSON.parse((await call(headers)).text)
  const zero = { checked: 0, changed: 0, failed: 0 }
  const runs = async () => (await root`select count(*)::int as n from private.reconcile_runs`)[0].n as number

  /** Pix gerado pelo app, com a ordem no Mercado Pago de teste. */
  async function pix(p: Place) {
    expect(await startPayment(p.hash, { kind: 'pix' })).toEqual({ result: 'ok' })
    const [row] = await root`select id, tab_id, mp_order_id from public.online_charges where establishment_id = ${p.id}`
    await age(row.id, 2)
    fake.requests.length = 0
    return { id: row.id as string, tab: row.tab_id as string, order: fake.orders.find((o) => o.id === row.mp_order_id)! }
  }
  const status = async (id: string) => (await root`select status from public.online_charges where id = ${id}`)[0].status

  async function approved() {
    const p = await place()
    const paid = await pix(p)
    fake.pay(paid.order)
    await getDb().execute(sql`select private.move_charge(${paid.id}, 'approved', 'screen')`)
    await age(paid.id, 60)
    return { ...paid, p }
  }

  it('sem aviso, encontra a devolução pelo id e não duplica o estorno', async () => {
    const paid = await approved()
    fake.refund(paid.order)
    expect(await counts()).toMatchObject({ checked: 1, changed: 1, failed: 0 })
    expect(await counts()).toEqual(zero)
    const rows = await root`select cents from public.payment_returns where charge_id = ${paid.id}`
    expect(rows.map((r) => r.cents)).toEqual([4000])
  })

  it('prioriza a pendência e só repete a consulta complementar depois de 24 horas', async () => {
    const paid = await approved()
    const pending = await pix(await place())
    fake.pay(pending.order)
    const runOne = () => runSchedule(null, 15, { charges: 1, chunk: 1, ms: 30000 })
    expect(await runOne()).toMatchObject({ checked: 1, changed: 1 })
    expect(await status(pending.id)).toBe('paid')
    expect(await runOne()).toMatchObject({ checked: 1, changed: 0 })
    expect(await counts()).toEqual(zero)
    await age(paid.id, 1500)
    await checkedAgo(paid.id, 1441)
    expect(await counts()).toMatchObject({ checked: 1, failed: 0 })
  })

  it('respeita prazo inicial, janela, Retry-After, conta de origem e trava da execução', async () => {
    const paid = await approved()
    await age(paid.id, 10)
    expect(await counts()).toEqual(zero)
    await age(paid.id, 91 * 1440)
    expect(await counts()).toEqual(zero)
    await age(paid.id, 60)
    await root`update public.online_charges set retry_at = now() + interval '1 hour' where id = ${paid.id}`
    expect(await counts()).toEqual(zero)
    await root`update public.online_charges set retry_at = null where id = ${paid.id}`
    expect(Array.from(await getDb().execute(sql`select * from private.claim_paid_recheck(-1, 10)`))).toEqual([])
    await root`update public.payment_accounts set mp_user_id = 'outra' where establishment_id = ${paid.p.id}`
    expect(await counts()).toEqual(zero)
    expect(fake.requests).toHaveLength(0)
  })

  it.each([
    ['sem o cabeçalho', {}],
    ['com o segredo errado', { authorization: `Bearer ${SECRET.slice(0, -1)}x` }],
    ['com um segredo de outro tamanho', { authorization: `Bearer ${SECRET}x` }],
    ['sem o `Bearer`', { authorization: SECRET }],
  ] as [string, Record<string, string>][])('responde 401 sem corpo %s', async (_, headers) => {
    const before = await runs()
    for (const method of ['GET', 'POST'] as const) {
      expect(await call(headers, method)).toEqual({ status: 401, cache: 'no-store', text: '' })
    }
    expect(await runs()).toBe(before)
  })

  it('confere o segredo antes do banco; falha geral é 500 sem corpo, e o log não leva chaves', async () => {
    const offline = 'postgresql://app_server:app_server_local@127.0.0.1:1/praia'
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const closed = await loadRoute({ DATABASE_URL: offline, CRON_SECRET: SECRET })
    expect((await closed.GET(request({ authorization: 'Bearer errado' }))).status).toBe(401)
    const failed = await closed.GET(request())
    expect([failed.status, await failed.text(), failed.headers.get('cache-control')]).toEqual([500, '', 'no-store'])
    const written = JSON.stringify(log.mock.calls)
    expect(written).toContain('Conciliação agendada falhou')
    expect(written).not.toContain('app_server_local')
    expect(written).not.toContain(SECRET)
    log.mockRestore()
  })

  it('sem `CRON_SECRET` definida, nem o valor vazio entra', async () => {
    vi.stubEnv('CRON_SECRET', undefined)
    vi.resetModules()
    const open = await import('@/app/mercado-pago/conciliar/route')
    for (const authorization of ['Bearer ', 'Bearer undefined', `Bearer ${SECRET}`]) {
      expect((await open.GET(request({ authorization }))).status).toBe(401)
    }
    vi.unstubAllEnvs()
  })

  it('sem pendência elegível, não chama o Mercado Pago', async () => {
    expect(await call()).toEqual({ status: 200, cache: 'no-store', text: JSON.stringify(zero) })
    expect(fake.requests).toEqual([])
  })

  it('grava a frequência do `vercel.json`, ou a que outro agendador informa por configuração', async () => {
    const last = async () => (await root`select every_minutes from private.reconcile_runs order by id desc limit 1`)[0].every_minutes
    await call()
    expect(await last()).toBe(15)
    const other = await loadRoute({ CRON_SECRET: SECRET, RECONCILE_EVERY_MINUTES: '5' })
    expect((await other.GET(request())).status).toBe(200)
    expect(await last()).toBe(5)
  })

  it('consulta cada uma com a sua chave, devolve só 3 contagens e avisa a equipe de quem mudou', async () => {
    const [a, b] = [await place('9201'), await place('9202')]
    const [paid, waiting] = [await pix(a), await pix(b)]
    fake.pay(paid.order)
    for (const method of ['POST', 'GET'] as const) {
      const response = await call(undefined, method)
      expect(response).toMatchObject({ status: 200, cache: 'no-store' })
      if (method === 'POST') {
        expect(JSON.parse(response.text)).toEqual({ checked: 2, changed: 1, failed: 0 })
        expect(fake.requests.map((r) => [r.url, r.authorization]).sort()).toEqual([
          [`/v1/orders/${paid.order.id}`, 'Bearer APP_USR-9201'],
          [`/v1/orders/${waiting.order.id}`, 'Bearer APP_USR-9202'],
        ].sort())
      }
    }
    expect([await status(paid.id), await status(waiting.id)]).toEqual(['paid', 'pending'])
    await Promise.all(next.later.map((task) => task()))
    expect(next.notified).toEqual([{ establishmentId: a.id }])
    const events = await root`select origin, to_state from public.charge_events where charge_id = ${paid.id} and to_state = 'approved'`
    expect(Array.from(events)).toEqual([{ origin: 'scheduler', to_state: 'approved' }])
  })

  it('a falha de um estabelecimento não impede os outros', async () => {
    const [broken, fine] = [await place(), await place()]
    const [first, second] = [await pix(broken), await pix(fine)]
    fake.pay(second.order)
    await root`update public.payment_accounts set access_token = 'ilegivel' where establishment_id = ${broken.id}`
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await counts()).toEqual({ checked: 2, changed: 1, failed: 1 })
    log.mockRestore()
    expect([await status(first.id), await status(second.id)]).toEqual(['pending', 'paid'])
  })

  it('com outra execução em andamento, ou com o `ce-id` repetido, responde zeros sem consultar', async () => {
    const p = await place()
    const { id } = await pix(p)
    const run = (await begin())!
    expect(await counts()).toEqual(zero)
    await end(run)
    const headers = { authorization: `Bearer ${SECRET}`, 'ce-id': `ce-${randomUUID()}` }
    expect(await counts(headers)).toMatchObject({ checked: 1 })
    await checkedAgo(id, 10)
    fake.requests.length = 0
    expect(await counts(headers)).toEqual(zero)
    expect(fake.requests).toEqual([])
    // A execução seguinte compensa.
    expect(await counts()).toMatchObject({ checked: 1 })
  })

  it('execuções sobrepostas não duplicam pagamento', async () => {
    const p = await place()
    const { id, order } = await pix(p)
    fake.pay(order)
    fake.state.delay = 200
    const both = await Promise.all([counts(), counts()])
    expect(both.map((c) => c.checked).sort()).toEqual([0, 1])
    expect((await root`select count(*)::int as n from public.payments where charge_id = ${id}`)[0].n).toBe(1)
  })

  it('não segura a comanda enquanto espera o Mercado Pago', async () => {
    const p = await place()
    const { tab } = await pix(p)
    fake.state.delay = 800
    const running = counts()
    await vi.waitFor(() => expect(fake.requests).toHaveLength(1), { interval: 10 })
    await root.begin((tx) => tx`select 1 from public.tabs where id = ${tab} for update nowait`)
    expect(await running).toMatchObject({ checked: 1, failed: 0 })
  })

  it('limita as cobranças da execução; o resto fica para a próxima', async () => {
    const p = await place()
    const id = await charge(p)
    await copies(id, 4)
    const limits = { charges: 3, chunk: 2, ms: 30_000 }
    expect(await runSchedule(null, 15, limits)).toMatchObject({ checked: 3, establishments: [] })
    const [run] = await root`select checked, remaining, result from private.reconcile_runs order by id desc limit 1`
    expect(run).toEqual({ checked: 3, remaining: 2, result: 'ok' })
    expect(await runSchedule(null, 15, limits)).toMatchObject({ checked: 2 })
  })

  it('para de separar quando o tempo da execução acaba', async () => {
    const p = await place()
    const id = await charge(p)
    await copies(id, 2)
    fake.state.delay = 100
    expect(await runSchedule(null, 15, { charges: 100, chunk: 1, ms: 50 })).toMatchObject({ checked: 1 })
  })

  it('passa sem cookie pelo middleware; a conexão da conta continua pedindo login', () => {
    expect(middleware(request({})).headers.get('location')).toBeNull()
    const connect = middleware(new NextRequest('http://localhost:3000/mercado-pago/conectar'))
    expect(connect.headers.get('location')).toContain('/entrar')
  })
})
