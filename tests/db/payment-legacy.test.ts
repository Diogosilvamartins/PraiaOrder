/**
 * Cobranças antigas, de antes da correção (T35 e T36, RF-36, RF-22, RF-26, RF-24, RNF-04 e RNF-05 da SPEC
 * pagamentos-duplicados-mercado-pago). As linhas são gravadas no formato antigo: sem parcela nem histórico.
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/db/client'
import { removeAccount, saveAccount } from '@/features/online-payment/account'
import { listInventory, moneyAct } from '@/features/online-payment/resolve'
import { runSchedule } from '@/features/online-payment/schedule'
import { fakeMercadoPago, type FakeOrder } from '../fake-mercado-pago'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, protectPayments, root } from './helpers'

const DAY = 24 * 60

let mp: Awaited<ReturnType<typeof fakeMercadoPago>>
beforeAll(async () => {
  mp = await fakeMercadoPago()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  // O acompanhamento das encerradas conta da implantação: um banco local antigo não pode mudar o resultado.
  await root`update private.legacy_deployment set deployed_at = now()`
})
beforeEach(() => { Object.assign(mp.state, { search: [], emptySearch: false }) })
afterAll(async () => {
  vi.restoreAllMocks()
  await mp.close()
})

const tokens = (who = '9') => ({ access_token: 'APP_USR-dono', refresh_token: 'TG-dono', user_id: who, expires_in: 15_552_000, public_key: 'APP_USR-publica' })

/** Mesa com um pedido de R$ 40,00, sem taxa de serviço, e conta conectada. */
async function place(name = 'Barraca') {
  const id = await newEstablishment(name)
  await root`update public.establishments set service_percent = 0 where id = ${id}`
  const owner = await member(id, 'owner')
  const manager = await member(id, 'manager')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning qr_token`
  expect(await saveAccount(owner, id, tokens())).toBe('ok')
  const hash = randomUUID()
  await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
  await identifyCustomer(hash)
  const items = JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])
  await getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${items}::jsonb, '')`)
  const [{ id: tabId }] = await root`select id from public.tabs where establishment_id = ${id}`
  const [{ id: sessionId }] = await root`select id from public.customer_sessions where token_hash = ${hash}`
  return { id, owner, manager, hash, tabId: tabId as string, sessionId: sessionId as string }
}
type Place = Awaited<ReturnType<typeof place>>

type Old = {
  status?: 'creating' | 'pending' | 'ended'; kind?: 'pix' | 'card'; cents?: number; account?: string | null
  /** Minutos antes da implantação. */
  before?: number; order?: string | null; session?: string | null
}

/** Uma cobrança como o app antigo a deixava, com o que a migração de estados preencheu. */
async function old(p: Place, { status = 'creating', kind = 'card', cents = 1000, account = '9', before = 60, order = null, session = p.sessionId }: Old = {}) {
  const state = status === 'ended' ? null : status === 'creating' ? 'creating' : kind === 'pix' ? 'waiting_pix' : 'in_review'
  const [row] = await root`
    insert into public.online_charges (establishment_id, tab_id, session_id, amount_cents, kind, status, state, confirmed_state,
      state_at, mp_user_id, mp_order_id, created_at, expires_at)
    select ${p.id}, ${p.tabId}, ${session}, ${cents}, ${kind}, ${status}, ${state}::text, nullif(${state}::text, 'creating'),
      m.at, ${account}, ${order}, m.at, m.at + interval '30 minutes'
    from (select deployed_at - make_interval(mins => ${before}) as at from private.legacy_deployment) m
    returning id`
  return row.id as string
}

/** A ordem que o Mercado Pago tem para uma cobrança antiga. */
async function order(chargeId: string, status = 'processed', detail = 'accredited') {
  const [c] = await root`select amount_cents, created_at from public.online_charges where id = ${chargeId}`
  const made: FakeOrder = { id: `ORD-${randomUUID()}`, external_reference: chargeId, total_amount: (c.amount_cents / 100).toFixed(2),
    status, status_detail: detail, created_date: new Date(c.created_at).toISOString() }
  mp.orders.push(made)
  return made
}

/** Um recebimento na mão, sem passar pela tela. */
const cash = (p: Place, cents: number) => root`insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by)
  values (${p.id}, ${p.tabId}, 'cash', ${cents}, ${randomUUID()}, ${p.owner})`

const adopt = (est: string) => getDb().execute(sql`select private.adopt_legacy(${est}::uuid) as r`).then((r) => r[0].r as number)
const row = async (id: string) => (await root`select * from public.online_charges where id = ${id}`)[0]
const state = async (id: string) => (await root`select status, state from public.online_charges where id = ${id}`)[0]
const payments = async (tab: string) => Array.from(await root`select amount_cents, charge_id from public.payments where tab_id = ${tab} and voided_at is null`)
const intents = async (est: string) => Array.from(await root`select * from public.payment_intents where establishment_id = ${est} order by id`)
const marked = async (id: string) => (await root`select private.needs_decision(${id}) as r`)[0].r as boolean
const inventory = async (user: string, est: string) => Object.fromEntries((await asUser(user, sql`select * from public.payment_inventory(${est}::uuid)`))
  .map((r) => [r.grp as string, [Number(r.quantity), Number(r.cents)]]))
const alerts = async (user: string, est: string) =>
  ((await asUser(user, sql`select public.staff_feed(${est}::uuid) as r`))[0].r as { alerts: string[] }).alerts
const start = async (p: Place) =>
  (await getDb().execute(sql`select private.start_charge(${p.hash}, 1, 'pix', null::uuid, 100::integer) as r`))[0].r as { error?: string }

/** Deixa a cobrança como se não tivesse sido consultada, na frente da fila. */
const due = (id: string) => root`update public.online_charges set checked_at = null where id = ${id}`
/** Uma execução do agendador que só consulta as cobranças deste estabelecimento. */
async function scheduled(p: Place) {
  // As sobras de outros testes ficam como recém-consultadas para não ocuparem o lote.
  await root`update public.online_charges set checked_at = now() + interval '1 minute' where establishment_id <> ${p.id}`
  await root`update private.reconcile_lock set expires_at = '-infinity'`
  return runSchedule(null, 15)
}

describe('adoção do legado', () => {
  it('a migração grava a data de implantação', async () => {
    const rows = await root`select deployed_at from private.legacy_deployment`
    expect(rows).toHaveLength(1)
    expect(rows[0].deployed_at).toBeInstanceOf(Date)
  })

  it('cada cobrança não resolvida ganha a própria parcela, ligada à sessão, e todas reservam o valor', async () => {
    const p = await place()
    await protectPayments(p.id, 'online')
    const a = await old(p, { cents: 1000 })
    const b = await old(p, { status: 'pending', kind: 'pix', cents: 1500, order: `ORD-${randomUUID()}` })
    expect(await adopt(p.id)).toBe(2)

    const made = await intents(p.id)
    expect(made).toHaveLength(2)
    expect(made.map((i) => [i.session_id, i.tab_id])).toEqual([[p.sessionId, p.tabId], [p.sessionId, p.tabId]])
    expect(new Set([(await row(a)).intent_id, (await row(b)).intent_id])).toEqual(new Set(made.map((i) => i.id)))
    const links = await root`select intent_id from public.payment_intent_sessions where establishment_id = ${p.id}`
    expect(links).toHaveLength(2)
    const [money] = await root`select * from private.tab_money(${p.tabId})`
    expect([money.reserved, money.available]).toEqual([2500, 1500])

    // Nova cobrança da sessão só depois de todas resolvidas.
    expect((await start(p)).error).toBe('waiting')
    await root`select private.move_charge(${a}, 'approved', 'legacy')`
    expect((await start(p)).error).toBe('waiting')
    await root`select private.move_charge(${b}, 'cancelled', 'legacy')`
    expect((await start(p)).error).toBeUndefined()
  })

  it('sem a sessão original, a parcela existe sem vínculo', async () => {
    const p = await place()
    await old(p, { session: null })
    expect(await adopt(p.id)).toBe(1)
    expect(await intents(p.id)).toMatchObject([{ session_id: null, amount_cents: 1000 }])
  })

  it('a linha no formato antigo, sem estado, ganha o estado que o status permite afirmar', async () => {
    const p = await place()
    const id = await old(p)
    await root`update public.online_charges set state = null, state_at = null where id = ${id}`
    await adopt(p.id)
    expect(await state(id)).toEqual({ status: 'creating', state: 'creating' })
  })

  it('comanda aberta: entra na conciliação e, com o prazo vencido, fica marcada para resolver', async () => {
    const p = await place()
    const id = await old(p, { kind: 'pix' })
    await adopt(p.id)
    expect(await marked(id)).toBe(true)
    await scheduled(p)
    expect((await row(id)).checked_at).not.toBeNull()
    expect(await state(id)).toEqual({ status: 'creating', state: 'creating' })
  })

  it('comanda fechada: o crédito é registrado na comanda original e aparece como pago acima do total', async () => {
    const p = await place()
    const id = await old(p, { cents: 1000 })
    await cash(p, 4000)
    await root`select private.close_if_paid(${p.tabId})`
    await adopt(p.id)
    expect((await inventory(p.owner, p.id)).closed_tab).toEqual([1, 1000])
    await order(id)
    await scheduled(p)
    expect(await state(id)).toEqual({ status: 'paid', state: 'approved' })
    expect((await payments(p.tabId)).map((x) => x.charge_id)).toContain(id)
    expect((await inventory(p.owner, p.id)).over_total).toEqual([1, 1000])
  })

  it('o agendador adota o legado antes de consultar', async () => {
    const p = await place()
    // A mais antiga de todas: entra no primeiro lote, mesmo com sobras de outros testes no banco.
    const id = await old(p, { before: 3000 * DAY })
    await scheduled(p)
    expect((await row(id)).intent_id).not.toBeNull()
  })

  it('rodar 2 vezes dá o mesmo resultado, e nada é apagado nem encerrado por idade', async () => {
    const p = await place()
    await old(p, { before: 400 * DAY })
    await old(p, { status: 'ended', before: 400 * DAY })
    await old(p, { account: '555', cents: 700 })
    const snapshot = async () => ({
      charges: Array.from(await root`select * from public.online_charges where establishment_id = ${p.id} order by id`),
      intents: await intents(p.id),
      events: Array.from(await root`select * from public.charge_events where establishment_id = ${p.id} order by id`),
    })
    expect(await adopt(p.id)).toBe(2)
    const first = await snapshot()
    expect(await adopt(p.id)).toBe(0)
    expect(await snapshot()).toEqual(first)
    expect(first.charges).toHaveLength(3)
    expect(first.charges.map((c) => c.status).sort()).toEqual(['creating', 'creating', 'ended'])
  })
})

describe('conta de origem indisponível', () => {
  it.each([
    ['trocada', '555', false], ['desconhecida', null, false], ['desconectada', '9', true],
  ] as const)('conta %s: não é consultada e vai para resolução manual', async (_, account, disconnected) => {
    const p = await place()
    const id = await old(p, { status: 'pending', account, order: `ORD-${randomUUID()}`, before: 1 })
    if (disconnected) await root`delete from public.payment_accounts where establishment_id = ${p.id}`
    await adopt(p.id)
    expect((await row(id)).review_reason).toBe('account_unavailable')
    expect(await marked(id)).toBe(true)
    const before = mp.requests.length
    await scheduled(p)
    expect((await row(id)).checked_at).toBeNull()
    expect(mp.requests.slice(before).filter((r) => r.url.includes(id))).toEqual([])
    const [event] = await root`select origin, reason, from_state, to_state from public.charge_events where charge_id = ${id}`
    expect(event).toMatchObject({ origin: 'legacy', reason: 'account_unavailable' })
    expect((await inventory(p.owner, p.id)).other_account).toEqual([1, 1000])
  })

  it('o cartão que o app antigo dava como em análise, sem prova, pode ser resolvido como não cobrado', async () => {
    const p = await place()
    const id = await old(p, { status: 'pending', account: '555', order: `ORD-${randomUUID()}` })
    await adopt(p.id)
    expect(await state(id)).toEqual({ status: 'pending', state: 'uncertain' })
    const answer = await moneyAct(p.owner, p.id, { kind: 'resolve', id, decision: 'not_charged', seen: 'uncertain',
      reason: 'Conferido no extrato da conta antiga', evidence: 'Extrato de hoje, linha das 14h' })
    expect(answer.result).toBe('ok')
    expect(await state(id)).toEqual({ status: 'ended', state: 'not_charged' })
  })
})

describe('encerradas sem número da ordem', () => {
  it('de até 30 dias: entra na busca e, com prova de crédito, registra 1 pagamento', async () => {
    const p = await place()
    const id = await old(p, { status: 'ended', before: 29 * DAY })
    await order(id)
    await scheduled(p)
    expect(await state(id)).toEqual({ status: 'paid', state: 'approved' })
    await due(id)
    await scheduled(p)
    expect(await payments(p.tabId)).toEqual([{ amount_cents: 1000, charge_id: id }])
  })

  it.each([
    ['aguardando Pix', 'action_required', 'waiting_transfer'], ['cancelada', 'canceled', 'canceled_transaction'],
    ['em análise', 'processing', 'in_process'],
  ])('ordem %s não é prova de crédito: a cobrança não muda', async (_, status, detail) => {
    const p = await place()
    const id = await old(p, { status: 'ended', kind: 'pix' })
    await order(id, status, detail)
    const before = await row(id)
    await scheduled(p)
    const after = await row(id)
    expect(after.checked_ok_at).not.toBeNull()
    expect({ ...after, checked_at: null, checked_ok_at: null }).toEqual({ ...before, checked_at: null, checked_ok_at: null })
  })

  it('entre 2 ordens, a creditada vale', async () => {
    const p = await place()
    const id = await old(p, { status: 'ended' })
    await order(id, 'canceled', 'canceled_transaction')
    await order(id)
    await scheduled(p)
    expect(await state(id)).toEqual({ status: 'paid', state: 'approved' })
    expect(await payments(p.tabId)).toHaveLength(1)
  })

  it('mais antiga que 30 dias: só aparece no inventário', async () => {
    const p = await place()
    const id = await old(p, { status: 'ended', before: 31 * DAY })
    await order(id)
    await scheduled(p)
    expect((await row(id)).checked_at).toBeNull()
    expect(await state(id)).toEqual({ status: 'ended', state: null })
    expect(await inventory(p.owner, p.id)).toEqual({ ended_inventory: [1, 1000] })
  })

  it('30 dias depois da implantação, o acompanhamento acaba', async () => {
    const p = await place()
    const id = await old(p, { status: 'ended' })
    await root`update private.legacy_deployment set deployed_at = now() - interval '31 days'`
    try {
      await scheduled(p)
      expect((await row(id)).checked_at).toBeNull()
      expect(await removeAccount(p.owner, p.id)).toBe('ok')
    } finally {
      await root`update private.legacy_deployment set deployed_at = now()`
    }
  })

  it('em verificação, a conta não é desconectada nem trocada, e a mesma pode reconectar', async () => {
    const p = await place()
    await old(p, { status: 'ended' })
    expect(await removeAccount(p.owner, p.id)).toBe('pix_open')
    expect(await saveAccount(p.owner, p.id, tokens('555'))).toBe('pix_open')
    expect(await saveAccount(p.owner, p.id, tokens('9'))).toBe('ok')
  })

  it('a de outra conta não prende a conta conectada', async () => {
    const p = await place()
    await old(p, { status: 'ended', account: '555' })
    expect(await removeAccount(p.owner, p.id)).toBe('ok')
  })
})

describe('inventário e aviso', () => {
  it('mostra quantidade e valor de cada grupo, igual antes e depois da adoção', async () => {
    const p = await place()
    await old(p, { cents: 1000 })
    await old(p, { cents: 500, status: 'pending', order: `ORD-${randomUUID()}` })
    await old(p, { cents: 300, account: '555' })
    await old(p, { cents: 200, status: 'ended' })
    await old(p, { cents: 100, status: 'ended', before: 40 * DAY })
    const expected = { open_tab: [2, 1500], other_account: [1, 300], ended_searched: [1, 200], ended_inventory: [1, 100] }
    expect(await inventory(p.owner, p.id)).toEqual(expected)
    await adopt(p.id)
    expect(await inventory(p.manager, p.id)).toEqual(expected)
  })

  it('a tela Pagamentos recebe o inventário do próprio estabelecimento, em centavos', async () => {
    const p = await place()
    const other = await place()
    await old(p, { cents: 1000 })
    expect(await listInventory(p.owner, p.id)).toEqual([{ grp: 'open_tab', quantity: 1, cents: 1000 }])
    expect(await listInventory(other.owner, p.id)).toEqual([])
  })

  it('comanda paga acima do total aparece no inventário e não conta como cobrança adotada', async () => {
    const p = await place()
    await cash(p, 4700)
    expect(await adopt(p.id)).toBe(0)
    expect(await inventory(p.owner, p.id)).toEqual({ over_total: [1, 700] })
    expect(await payments(p.tabId)).toHaveLength(1)
  })

  /** Recebimento sem os gatilhos: a comanda como estava antes de o excedente existir. */
  const paidBefore = (p: Place, cents: number, minutes: number) => root.begin(async (tx) => {
    await tx`set local session_replication_role = replica`
    await tx`insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by, created_at)
      select ${p.id}, ${p.tabId}, 'cash', ${cents}, ${randomUUID()}, ${p.owner}, deployed_at - make_interval(mins => ${minutes})
      from private.legacy_deployment`
  })
  const excesses = async (tab: string) => Array.from(await root`select origin, status, cents from public.tab_excess where tab_id = ${tab}`)

  it.each([['anterior', 60, 'legacy'], ['posterior', -1, 'overpaid']] as const)(
    'conversão de recebimento %s à implantação, executada 2 vezes, gera 1 excedente', async (_, minutes, origin) => {
      const p = await place()
      await paidBefore(p, 4700, minutes)
      expect(await excesses(p.tabId)).toEqual([])
      await adopt(p.id)
      await adopt(p.id)
      expect(await excesses(p.tabId)).toEqual([{ origin, status: 'open', cents: 700 }])
      expect(await payments(p.tabId)).toHaveLength(1)
    })

  it('cobrança nova não entra no legado', async () => {
    const p = await place()
    await start(p)
    expect(await inventory(p.owner, p.id)).toEqual({})
  })

  it('o legado gera 1 aviso resumido por estabelecimento, só para dono e gerente', async () => {
    const p = await place()
    const cashier = await member(p.id, 'cashier')
    await old(p)
    await old(p)
    await old(p, { account: '555' })
    const summary = (keys: string[]) => keys.filter((k) => k.startsWith('legado:') || k.startsWith('resolver:'))
    expect(summary(await alerts(p.owner, p.id))).toEqual([`legado:${p.id}`])
    await adopt(p.id)
    expect(summary(await alerts(p.manager, p.id))).toEqual([`legado:${p.id}`])
    expect(summary(await alerts(cashier, p.id))).toEqual([])
  })

  it('não mostra nem muda nada de outro estabelecimento', async () => {
    const p = await place()
    const other = await place()
    const id = await old(p)
    const waiter = await member(p.id, 'waiter')
    expect(await inventory(other.owner, p.id)).toEqual({})
    expect(await inventory(waiter, p.id)).toEqual({})
    expect(await adopt(other.id)).toBe(0)
    expect((await row(id)).intent_id).toBeNull()
  })

  it('a equipe não chama as funções internas, e a aplicação não lê a data de implantação', async () => {
    const p = await place()
    for (const query of [
      sql`select private.adopt_legacy(${p.id}::uuid)`, sql`select private.legacy_places(1)`,
      sql`select private.legacy_checking(null::public.online_charges)`, sql`select * from private.legacy_inventory(${p.id}::uuid)`,
      sql`select * from private.legacy_deployment`,
    ]) expect(await errorCode(asUser(p.owner, query))).toBe('42501')
    for (const query of [
      sql`select private.legacy_checking(null::public.online_charges)`, sql`select * from private.legacy_inventory(${p.id}::uuid)`,
      sql`select * from private.legacy_deployment`, sql`select * from public.payment_inventory(${p.id}::uuid)`,
    ]) expect(await errorCode(getDb().execute(query))).toBe('42501')
  })
})

describe('script do inventário', () => {
  const OWNER = 'postgresql://praia_owner:owner_local@127.0.0.1:54322/praia'
  const run = (url: string) => promisify(execFile)('node', ['scripts/payment-inventory.ts'],
    { env: { ...process.env, MIGRATION_DATABASE_URL: url }, maxBuffer: 20 * 1024 * 1024 })
  /** Tudo o que o inventário lê, com a versão de cada linha: regravar o mesmo valor também apareceria. */
  const everything = async (est: string) => Promise.all(['online_charges', 'payments', 'payment_intents', 'charge_events', 'tabs']
    .map(async (t) => Array.from(await root`select xmin::text as version, x.* from ${root(`public.${t}`)} x
      where establishment_id = ${est} order by id`)))

  it('mostra quantidade e valor por grupo e estabelecimento, sem dado pessoal, e não altera linhas', async () => {
    const p = await place('Barraca Sigilosa')
    await old(p, { cents: 123456 })
    await old(p, { cents: 200, status: 'ended' })
    await cash(p, 4700)
    const before = await everything(p.id)
    const { stdout } = await run(OWNER)
    const mine = stdout.split('\n').filter((line) => line.includes(p.id))
    expect(mine).toHaveLength(3)
    expect(mine.join('\n')).toMatch(/Não resolvidas, comanda aberta\s+1\s+R\$\s1\.234,56/)
    expect(mine.join('\n')).toMatch(/Encerradas sem número, em verificação\s+1\s+R\$\s2,00/)
    expect(mine.join('\n')).toMatch(/Comandas pagas acima do total\s+1\s+R\$\s7,00/)
    for (const secret of ['Barraca Sigilosa', 'Ana', '5573999990000', 'Mesa']) expect(mine.join('\n')).not.toContain(secret)
    expect(await everything(p.id)).toEqual(before)
  })

  it('recusa banco remoto sem conferência do certificado', async () => {
    await expect(run('postgresql://dono:segredo@banco.exemplo.test/praia')).rejects.toMatchObject({
      stderr: expect.stringContaining('sslmode=verify-full'),
    })
  })
})
