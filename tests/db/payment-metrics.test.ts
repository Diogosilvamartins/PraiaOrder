/**
 * Métricas e alertas da proteção contra cobrança duplicada (T56; RF-37, RF-38, RF-24 e RNF-05 da SPEC
 * pagamentos-duplicados-mercado-pago).
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/db/client'
import { saveAccount } from '@/features/online-payment/account'
import { reconcile, startPayment } from '@/features/online-payment/charges'
import { alertText } from '@/features/push/input'
import { fakeMercadoPago } from '../fake-mercado-pago'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, newUser, platformAdmin, root } from './helpers'

const DENIED = '42501'
const WHY = 'Conferido com o cliente'
const PROOF = 'Extrato de hoje, linha das 14h'

let mp: Awaited<ReturnType<typeof fakeMercadoPago>>
beforeAll(async () => {
  mp = await fakeMercadoPago()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterAll(async () => {
  vi.restoreAllMocks()
  await mp.close()
})

/** O agendador é global: cada teste define a única execução recente. */
async function scheduler(run: { minutesAgo: number; result?: 'ok' | 'failed'; every?: number | null } | null) {
  await root`update private.reconcile_runs set finished_at = now() - interval '10 days' where finished_at > now() - interval '10 days'`
  if (!run) return
  const { minutesAgo, result = 'ok', every = 15 } = run
  await root`insert into private.reconcile_runs (started_at, finished_at, result, every_minutes, remaining)
    values (now() - make_interval(mins => ${minutesAgo + 1}), now() - make_interval(mins => ${minutesAgo}), ${result}, ${every}, 3)`
}
beforeEach(() => scheduler({ minutesAgo: 1 }))

/** Barraca com conta conectada; `table` abre uma mesa com um pedido de R$ 40,00, sem taxa. */
async function place() {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = 0 where id = ${id}`
  const owner = await member(id, 'owner')
  const manager = await member(id, 'manager')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  expect(await saveAccount(owner, id, { access_token: 'APP_USR-dono', refresh_token: 'TG-dono', user_id: '9', expires_in: 15_552_000, public_key: 'APP_USR-publica' })).toBe('ok')
  let n = 0
  const table = async () => {
    const label = `Mesa secreta ${++n}`
    const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', ${label}) returning qr_token`
    const hash = randomUUID()
    await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
    await identifyCustomer(hash)
    await getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid,
      ${JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])}::jsonb, '')`)
    const [row] = await root`select id from public.tabs where establishment_id = ${id} order by opened_at desc, id limit 1`
    const [session] = await root`select id from public.customer_sessions where token_hash = ${hash}`
    return { tab: row.id as string, hash, session: session.id as string }
  }
  return { id, owner, manager, table }
}
type Place = Awaited<ReturnType<typeof place>>

/** Cobrança montada direto na tabela, com a idade informada em minutos. */
async function charge(p: Place, tab: string, cents: number, { state = 'uncertain', status = 'pending', age = 1, kind = 'card' } = {}) {
  const [row] = await root`insert into public.online_charges (establishment_id, tab_id, amount_cents, kind, status, state, mp_user_id, mp_order_id, created_at, state_at)
    values (${p.id}, ${tab}, ${cents}, ${kind}, ${status}, ${state}, '9', ${`ORD-${randomUUID()}`},
      now() - make_interval(mins => ${age}), now() - make_interval(mins => ${age})) returning id`
  return row.id as string
}

const rpc = async <T,>(user: string, query: ReturnType<typeof sql>) => (await asUser(user, query))[0].r as T
type Feed = { rev: string; alerts: string[] }
const feed = (user: string, p: Place) => rpc<Feed>(user, sql`select public.staff_feed(${p.id}) as r`)
const keys = async (user: string, p: Place, ...kinds: string[]) =>
  (await feed(user, p)).alerts.filter((key) => kinds.includes(key.split(':')[0])).sort()

type Amount = { count: number; cents: number }
type Metrics = {
  unresolved: (Amount & { state: string; oldestMinutes: number })[]
  manual: { open: number; resolved: number; avgMinutes: number | null }
  duplicates: number
  debts: Amount; excess: Amount; loss: Amount; courtesy: Amount
  recovery: { loss: number; courtesy: number }
  pixCancels: { cancelled: number; unconfirmed: number }
  queries: { lastOkAt: string | null; failures: number }
}
const metrics = (user: string, p: Place) => rpc<Metrics | null>(user, sql`select public.payment_metrics(${p.id}) as r`)

type Health = {
  scheduler: { ok: boolean; lastRun: { startedAt: string; finishedAt: string | null; seconds: number | null; result: string | null } | null
    lastOkAt: string | null; failures: number; remaining: number; everyMinutes: number; limitMinutes: number }
  places: { id: string; unresolved: number; oldestMinutes: number; manual: number; late: number }[]
}
const health = (user: string) => rpc<Health>(user, sql`select public.platform_payment_health() as r`)

/** Libera a mesa com a conta em aberto: a cobrança reserva tudo e depois é recusada. */
async function debtor(p: Place) {
  const { tab } = await p.table()
  const held = await charge(p, tab, 4000)
  expect(await rpc(p.manager, sql`select public.release_tab(${tab}, ${WHY}) as r`)).toBe('ok')
  await root`update public.online_charges set status = 'ended', state = 'refused' where id = ${held}`
  const [debt] = await root`select id from public.tab_debts where tab_id = ${tab}`
  return { tab, debt: debt.id as string }
}
const writeOff = async (p: Place, debt: string, category: 'prejuizo' | 'cortesia') =>
  expect(await rpc(p.manager, sql`select public.write_off_debt(${debt}, ${category}, ${WHY}, ${PROOF}) as r`)).toBe('ok')
const cash = (p: Place, tab: string, cents: number) => root`
  insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by)
  values (${p.id}, ${tab}, 'cash', ${cents}, ${randomUUID()}, ${p.owner})`
const excess = async (p: Place, tab: string, cents: number) => (await root`
  insert into public.tab_excess (establishment_id, tab_id, origin, cents) values (${p.id}, ${tab}, 'overpaid', ${cents}) returning id`)[0].id as string
/** Segunda ordem aprovada na mesma referência: excedente próprio. */
async function secondOrder(p: Place, tab: string) {
  const id = await charge(p, tab, 1000, { state: 'approved', status: 'paid' })
  for (const order of ['A', 'B']) {
    await root`insert into public.charge_orders (establishment_id, tab_id, charge_id, mp_order_id, state)
      values (${p.id}, ${tab}, ${id}, ${`${order}-${id}`}, 'approved')`
  }
  // O gatilho das ordens já abre o excedente da segunda.
  return id
}

describe('métricas', () => {
  it('produz exatamente os números do cenário, com cada classe em separado', async () => {
    const p = await place()
    await debtor(p) // pendência de R$ 40,00
    const lost = await debtor(p)
    await writeOff(p, lost.debt, 'prejuizo')
    const gift = await debtor(p)
    await writeOff(p, gift.debt, 'cortesia')
    const back = await debtor(p)
    await writeOff(p, back.debt, 'prejuizo')
    await cash(p, back.tab, 1000) // recupera R$ 10,00 do prejuízo

    const a = await p.table()
    await excess(p, a.tab, 500)
    const b = await p.table()
    await secondOrder(p, b.tab)

    const c = await p.table()
    const old = await charge(p, c.tab, 1000, { age: 30 })
    await charge(p, c.tab, 2000, { age: 10 })
    await charge(p, c.tab, 700, { state: 'waiting_pix', age: 3, kind: 'pix' })
    await root`update public.online_charges set flagged_at = now() - interval '20 minutes' where id = ${old}`
    const [{ role }] = await root`select role from public.memberships where establishment_id = ${p.id} and user_id = ${p.manager}`
    const decided = await charge(p, c.tab, 100, { state: 'refused', status: 'ended', age: 90 })
    await root`update public.online_charges set flagged_at = now() - interval '40 minutes' where id = ${decided}`
    await root`insert into public.money_actions (establishment_id, tab_id, charge_id, action, actor_id, actor_role, reason, evidence, cents, values_before, values_after)
      values (${p.id}, ${c.tab}, ${decided}, 'charge.not_charged', ${p.manager}, ${role}, ${WHY}, ${PROOF}, 100, '{}', '{}')`

    for (const [result, minutes] of [['ok', 9], ['waiting', 8], [null, 5]] as const) {
      const target = await charge(p, c.tab, 100, { state: 'cancelled', status: 'ended', kind: 'pix' })
      await root`insert into public.charge_cancels (establishment_id, tab_id, charge_id, actor_id, actor_role, reason, cents, result, created_at, finished_at)
        values (${p.id}, ${c.tab}, ${target}, ${p.manager}, ${role}, ${WHY}, 100, ${result},
          now() - make_interval(mins => ${minutes}), ${result === null ? null : new Date()})`
    }
    await getDb().execute(sql`select private.charge_checked(${old}, false, null)`)
    await getDb().execute(sql`select private.charge_checked(${old}, false, null)`)
    await getDb().execute(sql`select private.charge_checked(${old}, true, null)`)

    const found = (await metrics(p.owner, p))!
    expect(found.unresolved.sort((x, y) => x.state.localeCompare(y.state))).toEqual([
      { state: 'uncertain', count: 2, cents: 3000, oldestMinutes: 30 },
      { state: 'waiting_pix', count: 1, cents: 700, oldestMinutes: 3 },
    ])
    expect(found.manual).toEqual({ open: 2, resolved: 1, avgMinutes: 40 })
    expect(found.duplicates).toBe(1)
    expect(found.debts).toEqual({ count: 1, cents: 4000 })
    expect(found.excess).toEqual({ count: 2, cents: 1500 })
    expect(found.loss).toEqual({ count: 2, cents: 7000 })
    expect(found.courtesy).toEqual({ count: 1, cents: 4000 })
    expect(found.recovery).toEqual({ loss: 1000, courtesy: 0 })
    expect(found.pixCancels).toEqual({ cancelled: 1, unconfirmed: 2 })
    expect(found.queries.failures).toBe(2)
    expect(found.queries.lastOkAt).not.toBeNull()
    expect(await metrics(p.manager, p)).toEqual(found)
  })

  it('só dono e gerente do próprio estabelecimento veem', async () => {
    const p = await place()
    const other = await place()
    for (const role of ['waiter', 'cashier', 'courier', 'kitchen', 'bar'] as const) {
      expect(await metrics(await member(p.id, role), p)).toBeNull()
    }
    expect(await metrics(other.owner, p)).toBeNull()
    expect(await metrics(await newUser(), p)).toBeNull()
    expect(await metrics(await platformAdmin(), p)).toBeNull()
  })
})

describe('plataforma', () => {
  it('só o admin lê, e não recebe valor, nome, mesa nem WhatsApp', async () => {
    const p = await place()
    const { tab } = await p.table()
    const id = await charge(p, tab, 9876543, { age: 70 })
    await root`update public.online_charges set flagged_at = now() where id = ${id}`
    for (const user of [p.owner, p.manager, await newUser()]) expect(await errorCode(health(user))).toBe(DENIED)

    const found = await health(await platformAdmin())
    expect(found.places.find((x) => x.id === p.id)).toEqual({ id: p.id, unresolved: 1, oldestMinutes: 70, manual: 1, late: 1 })
    expect(found.scheduler).toMatchObject({ ok: true, remaining: 3, everyMinutes: 15, limitMinutes: 45, lastRun: { result: 'ok', seconds: 60 } })
    expect(Object.keys(found)).toEqual(['places', 'webhook', 'scheduler'])
    const text = JSON.stringify(found)
    for (const secret of ['9876543', 'Mesa secreta', 'Ana', '5573999990000', 'Barraca', 'cents']) expect(text).not.toContain(secret)
  })

  it.each([
    ['parado', { minutesAgo: 46 }],
    ['desligado', null],
    ['com erro', { minutesAgo: 1, result: 'failed' as const }],
    ['parado numa frequência de 5 min', { minutesAgo: 26, every: 5 }],
  ])('mostra falha com o agendador %s', async (_, run) => {
    await scheduler(run)
    expect((await health(await platformAdmin())).scheduler.ok).toBe(false)
  })

  it('dá o limite pela frequência informada: 2 vezes mais 15 min', async () => {
    const boss = await platformAdmin()
    await scheduler({ minutesAgo: 24, every: 5 })
    expect((await health(boss)).scheduler).toMatchObject({ ok: true, limitMinutes: 25 })
    await scheduler({ minutesAgo: 44, every: null })
    expect((await health(boss)).scheduler).toMatchObject({ ok: true, everyMinutes: 15, limitMinutes: 45 })
  })
})

const NEW = ['duplicidade', 'pendencia', 'credito', 'chave', 'atraso']

describe('alertas', () => {
  it('cada condição gera 1 chave para dono e gerente, sem repetir, e some quando termina', async () => {
    const p = await place()
    const { tab: owed, debt } = await debtor(p)
    const b = await p.table()
    const duplicate = await secondOrder(p, b.tab)
    const c = await p.table()
    const late = await charge(p, c.tab, 1000, { age: 50 })
    await charge(p, c.tab, 1000, { age: 60 })

    const expected = [`atraso:${p.id}`, `duplicidade:${duplicate}`, `pendencia:${debt}`].sort()
    expect(await keys(p.owner, p, ...NEW)).toEqual(expected)
    expect(await keys(p.manager, p, ...NEW)).toEqual(expected)
    expect(await keys(p.owner, p, ...NEW)).toEqual(expected)
    for (const role of ['waiter', 'cashier', 'courier'] as const) {
      expect(await keys(await member(p.id, role), p, ...NEW)).toEqual([])
    }

    await root`update public.online_charges set checked_ok_at = now() where establishment_id = ${p.id} and status = 'pending'`
    await root`update public.tab_excess set status = 'extinct', cents = 0, closed_at = now() where tab_id = ${b.tab}`
    await cash(p, owed, 4000)
    expect(await keys(p.owner, p, ...NEW)).toEqual([])
    expect(late).toBeDefined()
  })

  it('a pendência some com a baixa e volta quando a baixa é revertida', async () => {
    const p = await place()
    const { debt } = await debtor(p)
    const before = (await feed(p.owner, p)).rev
    await writeOff(p, debt, 'cortesia')
    expect(await keys(p.owner, p, 'pendencia')).toEqual([])
    expect((await feed(p.owner, p)).rev).not.toBe(before)
    const [action] = await root`select id from public.money_actions where establishment_id = ${p.id} and action = 'debt.write_off'`
    expect(await rpc(p.owner, sql`select public.revert_action(${action.id}, ${WHY}, ${PROOF}) as r`)).toBe('ok')
    expect(await keys(p.owner, p, 'pendencia')).toEqual([`pendencia:${debt}`])
  })

  it('pendência com o pedido cancelado não alerta', async () => {
    const p = await place()
    const { tab, debt } = await debtor(p)
    expect(await keys(p.owner, p, 'pendencia')).toEqual([`pendencia:${debt}`])
    await root`update public.orders set status = 'cancelled' where tab_id = ${tab}`
    expect(await keys(p.owner, p, 'pendencia')).toEqual([])
  })

  it('2 créditos na mesma parcela alertam enquanto a comanda está aberta', async () => {
    const p = await place()
    const { tab, session } = await p.table()
    const [intent] = await root`insert into public.payment_intents (establishment_id, tab_id, session_id, amount_cents)
      values (${p.id}, ${tab}, ${session}, 1000) returning id`
    for (let i = 0; i < 2; i++) {
      const id = await charge(p, tab, 1000, { state: 'approved', status: 'paid' })
      await root`update public.online_charges set intent_id = ${intent.id} where id = ${id}`
    }
    expect(await keys(p.owner, p, 'duplicidade')).toEqual([`duplicidade:${intent.id}`])
    expect((await metrics(p.owner, p))!.duplicates).toBe(1)
    await root`update public.tabs set status = 'closed', closed_at = now() where id = ${tab}`
    expect(await keys(p.owner, p, 'duplicidade')).toEqual([])
  })

  it('crédito depois de "não cobrado" alerta por 7 dias', async () => {
    const p = await place()
    const { tab } = await p.table()
    const id = await charge(p, tab, 1000, { state: 'not_charged', status: 'ended' })
    expect(await keys(p.owner, p, 'credito')).toEqual([])
    await getDb().execute(sql`select private.move_charge(${id}, 'approved', 'scheduler')`)
    expect(await keys(p.owner, p, 'credito')).toEqual([`credito:${id}`])
  })

  it('crédito online depois da baixa alerta', async () => {
    const p = await place()
    const { tab, debt } = await debtor(p)
    await writeOff(p, debt, 'prejuizo')
    const id = await charge(p, tab, 1000)
    await getDb().execute(sql`select private.move_charge(${id}, 'approved', 'scheduler')`)
    expect(await keys(p.owner, p, 'credito')).toEqual([`credito:${id}`])
  })

  it('o atraso segue a frequência do agendador', async () => {
    const p = await place()
    const { tab } = await p.table()
    await charge(p, tab, 1000, { age: 30 })
    expect(await keys(p.owner, p, 'atraso')).toEqual([])
    await scheduler({ minutesAgo: 1, every: 5 })
    expect(await keys(p.owner, p, 'atraso')).toEqual([`atraso:${p.id}`])
  })

  it('a chave recusada alerta até uma consulta dar certo', async () => {
    const p = await place()
    const { hash } = await p.table()
    mp.state.card = 'lost'
    await startPayment(hash, { kind: 'card', parts: 1, cents: 4000, token: 'tok_teste_123', method: 'master', type: 'credit_card', document: { type: 'CPF', number: '12345678909' } })
    const again = () => root`update public.online_charges set checked_at = null, retry_at = null, state_at = now() - interval '2 minutes'
      where establishment_id = ${p.id}`
    await again()
    mp.state.search = [{ status: 401 }]
    await reconcile({ establishmentId: p.id })
    expect(await keys(p.owner, p, 'chave')).toEqual([`chave:${p.id}`])
    await again()
    mp.state.search = []
    await reconcile({ establishmentId: p.id })
    expect(await keys(p.owner, p, 'chave')).toEqual([])
  })

  it('reconectar a conta encerra o alerta da chave', async () => {
    const p = await place()
    await getDb().execute(sql`select private.key_checked(${p.id}, '9', true)`)
    expect(await keys(p.owner, p, 'chave')).toEqual([`chave:${p.id}`])
    expect(await saveAccount(p.owner, p.id, { access_token: 'APP_USR-novo', refresh_token: 'TG-novo', user_id: '9', expires_in: 15_552_000, public_key: 'APP_USR-publica' })).toBe('ok')
    expect(await keys(p.owner, p, 'chave')).toEqual([])
  })

  it('um estabelecimento não alerta o outro', async () => {
    const p = await place()
    const other = await place()
    await debtor(p)
    expect(await keys(other.owner, other, ...NEW)).toEqual([])
  })

  it('o texto do aviso não leva nome, mesa nem valor', () => {
    for (const kind of NEW) expect(alertText([`${kind}:x`])).not.toBe('Há uma novidade')
  })
})

describe('permissões das funções novas', () => {
  it('o papel da aplicação não chama as funções internas', async () => {
    const p = await place()
    for (const query of [sql`select private.late_after()`, sql`select private.sync_debt(${randomUUID()})`,
      sql`select private.charge_late(c) from public.online_charges c`]) {
      expect(await errorCode(asUser(p.owner, query))).toBe(DENIED)
    }
    expect(await errorCode(asUser(p.owner, sql`select private.key_checked(${p.id}, '9', true)`))).toBe(DENIED)
  })
})
