/**
 * Parcela persistente e reserva online (T29, RF-01 a RF-05, RF-07, RF-08, RF-23, RF-24, RF-26, RF-41, RNF-01,
 * RNF-05 e CT-06 da SPEC pagamentos-duplicados-mercado-pago).
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/db/client'
import { hashToken, newToken } from '@/features/customer/session'
import { placeDelivery } from '@/features/delivery/delivery'
import { saveAccount } from '@/features/online-payment/account'
import { startPayment } from '@/features/online-payment/charges'
import { fakeMercadoPago, type FakeOrder } from '../fake-mercado-pago'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, protectPayments, root } from './helpers'

const app = postgres(process.env.DATABASE_URL!, { max: 1 })
let mp: Awaited<ReturnType<typeof fakeMercadoPago>>
beforeAll(async () => {
  mp = await fakeMercadoPago()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterAll(async () => {
  vi.restoreAllMocks()
  await mp.close()
  await app.end()
})

const tokens = { access_token: 'APP_USR-dono', refresh_token: 'TG-dono', user_id: '9', expires_in: 15_552_000, public_key: 'APP_USR-publica' }
const one = async <T = unknown>(query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r as T

type Kind = 'pix' | 'card'
type Started = { id?: string; cents?: number; ready?: boolean; repeat?: boolean; state?: string; error?: string }
type Attempt = { kind: Kind; cents: number; state: string; manual: boolean }
type View = { total: number; paid: number; charge: unknown; attempt: Attempt | null; available: number; otherPayment: boolean }

const start = (hash: string, kind: Kind = 'pix', cents: number | null = null, key: string | null = null, order: string | null = null, parts = 1) =>
  one<Started>(sql`select private.start_charge(${hash}, ${parts}, ${kind}, ${order}::uuid, ${cents}::integer, ${key}::uuid) as r`)
/** A ordem existe no Mercado Pago: o Pix fica aguardando e o cartão, em análise. */
const sent = (id: string) => getDb().execute(sql`select private.charge_created(${id}, ${randomUUID()}, ${'codigo'}, ${null})`)
const move = (id: string, state: string) => getDb().execute(sql`select private.move_charge(${id}, ${state}, 'screen')`)
const tabView = (hash: string) => one<View>(sql`select private.customer_tab(${hash}) as r`)

/** Comanda de R$ 40,00 numa mesa, com conta conectada. */
async function place(level?: 'online' | 'completa') {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = 0 where id = ${id}`
  const owner = await member(id, 'owner')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning qr_token`
  expect(await saveAccount(owner, id, tokens)).toBe('ok')
  if (level) await protectPayments(id, level)
  const join = async () => {
    const hash = randomUUID()
    await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
    await identifyCustomer(hash)
    return hash
  }
  const hash = await join()
  const order = () => getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid,
    ${JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])}::jsonb, '')`)
  await order()
  const [{ id: tabId }] = await root`select id from public.tabs where establishment_id = ${id}`
  const charges = async () => Array.from(await root`select id, kind, amount_cents, status, state, intent_id, request_key, protection
    from public.online_charges where tab_id = ${tabId} order by created_at, id`)
  const intents = async () => Array.from(await root`select id, amount_cents, ended_at from public.payment_intents
    where tab_id = ${tabId} order by created_at, id`)
  const age = (minutes: number) => root`update public.online_charges set created_at = created_at - make_interval(mins => ${minutes}),
    state_at = state_at - make_interval(mins => ${minutes}) where tab_id = ${tabId}`
  const split = async () => (await asUser(owner, sql`select public.split_tab(${tabId}, '{}'::uuid[]) as r`))[0].r as string
  /** Outra mesa do mesmo estabelecimento, com um pedido igual. */
  const table = async (label: number) => {
    const [next] = await root`insert into public.spots (establishment_id, sector_id, kind, label)
      values (${id}, ${sector.id}, 'table', ${String(label)}) returning qr_token`
    const guest = randomUUID()
    await getDb().execute(sql`select private.open_customer_session(${next.qr_token}, ${guest}, ${null})`)
    await identifyCustomer(guest)
    await getDb().execute(sql`select private.place_order(${guest}, ${randomUUID()}::uuid,
      ${JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])}::jsonb, '')`)
    const [{ tab_id: tab }] = await root`select o.tab_id from public.orders o join public.customer_sessions c on c.id = o.session_id
      where c.token_hash = ${guest}`
    return { hash: guest, tabId: tab as string }
  }
  return { id, owner, hash, join, order, table, tabId: tabId as string, charges, intents, age, split }
}

const NEW_REQUESTS: [string, Kind, number][] = [
  ['Pix do mesmo valor', 'pix', 4000], ['Pix de outro valor', 'pix', 1000],
  ['cartão do mesmo valor', 'card', 4000], ['cartão de outro valor', 'card', 1000],
]

/** Cartão nos 3 estados não resolvidos, com e sem a marca de resolução manual, criado há 24 h. */
const CARDS = (['creating', 'in_review', 'uncertain'] as const).flatMap((state) => [false, true].map((marked) => ({ state, marked })))

describe.each(['online', 'completa'] as const)('nível %s', (level) => {
  it.each(CARDS)('cartão $state (marca: $marked) recusa os 4 pedidos novos', async ({ state, marked }) => {
    const p = await place(level)
    const { id } = await start(p.hash, 'card', 4000)
    if (state === 'in_review') await sent(id!)
    if (state === 'uncertain') await move(id!, 'uncertain')
    if (marked) await root`update public.online_charges set review_reason = 'duplicate_order', flagged_at = now() where id = ${id!}`
    await p.age(24 * 60)
    for (const [name, kind, cents] of NEW_REQUESTS) {
      const answer = await start(p.hash, kind, cents)
      // O mesmo cartão em análise não cria nada: a tela continua mostrando a análise.
      if (state === 'in_review' && kind === 'card' && cents === 4000) expect(answer, name).toMatchObject({ id, ready: true })
      else expect(answer, name).toEqual({ error: 'waiting' })
    }
    expect(await p.charges()).toHaveLength(1)
  })
})

describe('reserva no nível online', () => {
  it('o mesmo Pix volta, mesmo com parte digitada; outro valor ou meio espera', async () => {
    const p = await place('online')
    const { id } = await start(p.hash, 'pix', 2000)
    expect(await start(p.hash, 'pix', 2000)).toEqual({ error: 'waiting' })
    await sent(id!)
    expect(await start(p.hash, 'pix', 2000)).toMatchObject({ id, cents: 2000, ready: true })
    expect(await start(p.hash, 'pix', 1000)).toEqual({ error: 'waiting' })
    expect(await start(p.hash, 'card', 2000)).toEqual({ error: 'waiting' })
    expect(await p.charges()).toHaveLength(1)
  })

  it('outra pessoa paga só o disponível, sem limite de idade', async () => {
    const p = await place('online')
    const friend = await p.join()
    const third = await p.join()
    await start(p.hash, 'pix', 2000)
    await p.age(24 * 60)
    expect(await start(friend, 'pix', 4000)).toEqual({ error: 'changed' })
    expect(await start(friend, 'pix', 2001)).toEqual({ error: 'changed' })
    expect(await p.charges()).toHaveLength(1)
    expect(await start(friend)).toMatchObject({ cents: 2000, ready: false })
    expect(await start(third, 'pix', 1)).toEqual({ error: 'waiting' })
  })

  it('cobrança sem parcela, gravada antes da correção, também segura a própria sessão', async () => {
    const p = await place('online')
    await root`insert into public.online_charges (establishment_id, tab_id, session_id, amount_cents, kind, state, state_at)
      select ${p.id}, ${p.tabId}, s.id, 1000, 'card', 'uncertain', now() from public.customer_sessions s where s.token_hash = ${p.hash}`
    expect(await start(p.hash, 'pix', 1000)).toEqual({ error: 'waiting' })
    expect(await start(await p.join(), 'pix', 3000)).toMatchObject({ cents: 3000 })
  })

  it('a divisão fica travada enquanto houver cobrança não resolvida, de qualquer idade', async () => {
    const p = await place('online')
    const { id } = await start(p.hash, 'pix', 1000)
    await p.age(24 * 60)
    expect(await p.split()).toBe('locked')
    await move(id!, 'refused')
    expect(await p.split()).toBe('ok')
  })

  it('resolvida a cobrança, a mesma sessão paga de novo', async () => {
    const p = await place('online')
    const first = await start(p.hash, 'card', 1000)
    await move(first.id!, 'refused')
    expect(await start(p.hash, 'pix', 1000)).toMatchObject({ cents: 1000, ready: false })
  })
})

describe('chave do pedido (RF-08)', () => {
  it.each([undefined, 'online'] as const)('a mesma chave devolve a cobrança original (nível %s)', async (level) => {
    const p = await place(level)
    const key = randomUUID()
    const first = await start(p.hash, 'card', 1000, key)
    expect(await start(p.hash, 'card', 1000, key)).toMatchObject({ id: first.id, cents: 1000, ready: true, repeat: true, state: 'creating' })
    await move(first.id!, 'approved')
    expect(await start(p.hash, 'card', 1000, key)).toMatchObject({ id: first.id, repeat: true, state: 'approved' })
    expect(await p.charges()).toHaveLength(1)
    expect(await start(p.hash, 'pix', 1000, key)).toEqual({ error: 'invalid' })
    expect(await start(p.hash, 'card', 1001, key)).toEqual({ error: 'invalid' })
  })

  it('a mesma chave em outra sessão é um pedido novo e não mostra a cobrança original', async () => {
    const p = await place('online')
    const key = randomUUID()
    const first = await start(p.hash, 'pix', 1000, key)
    const other = await start(await p.join(), 'pix', 1000, key)
    expect(other).toMatchObject({ cents: 1000, ready: false })
    expect(other.id).not.toBe(first.id)
    expect(other.repeat).toBeUndefined()
  })
})

describe('parcela persistente (RF-26)', () => {
  it('trocar o meio mantém a parcela e mudar o valor cria outra', async () => {
    const p = await place('online')
    for (const [kind, cents] of [['pix', 1000], ['card', 1000], ['card', 1500]] as const) {
      const { id } = await start(p.hash, kind, cents)
      await move(id!, 'refused')
    }
    const [pix, card, other] = await p.charges()
    expect(card.intent_id).toBe(pix.intent_id)
    expect(other.intent_id).not.toBe(pix.intent_id)
    const intents = await p.intents()
    expect(intents.map((i) => i.amount_cents)).toEqual([1000, 1500])
    expect(intents[0].ended_at).not.toBeNull()
    expect(intents[1].ended_at).toBeNull()
  })

  it('parcela paga não é reaproveitada, e duas sessões têm parcelas diferentes', async () => {
    const p = await place('online')
    const friend = await p.join()
    const first = await start(p.hash, 'pix', 1000)
    await start(friend, 'pix', 1000)
    await move(first.id!, 'approved')
    await start(p.hash, 'pix', 1000)
    expect(await p.intents()).toHaveLength(3)
    expect(new Set((await p.charges()).map((c) => c.intent_id)).size).toBe(3)
  })

  it('a parcela e a reserva sobrevivem ao fim da sessão', async () => {
    const p = await place('online')
    await start(p.hash, 'pix', 4000)
    await root`update public.customer_sessions set expires_at = now() where token_hash = ${p.hash}`
    expect(await p.intents()).toHaveLength(1)
    expect(await start(await p.join(), 'pix', 1)).toEqual({ error: 'waiting' })
  })

  it('identificador de parcela de outra comanda é recusado pelo banco', async () => {
    const a = await place('online')
    const b = await place('online')
    await start(a.hash)
    // Sem cobrança em aberto na outra parcela: quem recusa é a chave estrangeira, não o índice único.
    await move((await start(b.hash)).id!, 'refused')
    const [other] = await b.intents()
    const [charge] = await a.charges()
    expect(await errorCode(root`update public.online_charges set intent_id = ${other.id} where id = ${charge.id}`)).toBe('23503')
    expect(await errorCode(root`insert into public.payment_intent_sessions (intent_id, session_id, establishment_id, tab_id)
      select ${other.id}, s.id, ${a.id}, ${a.tabId} from public.customer_sessions s where s.token_hash = ${a.hash}`)).toBe('23503')
  })

  it('o banco garante 1 cobrança não resolvida por parcela e por sessão, só nas criadas com a proteção', async () => {
    const copy = (id: string, sessionToo: boolean) => root`insert into public.online_charges
      (establishment_id, tab_id, session_id, amount_cents, kind, state, state_at, intent_id, protection)
      select establishment_id, tab_id, case when ${sessionToo} then session_id end, amount_cents, kind, state, state_at,
        case when ${sessionToo} then null else intent_id end, protection
      from public.online_charges where id = ${id}`
    const p = await place('online')
    const { id } = await start(p.hash)
    expect(await errorCode(copy(id!, false))).toBe('23505')
    expect(await errorCode(copy(id!, true))).toBe('23505')

    const off = await place()
    const free = await start(off.hash)
    expect(await errorCode(copy(free.id!, false))).toBe('ok')
    expect(await errorCode(copy(free.id!, true))).toBe('ok')
  })
})

describe('proteção desligada e mudança de nível', () => {
  it('grava a parcela e segue as regras atuais; ao subir, a sessão espera todas', async () => {
    const p = await place()
    const card = await start(p.hash, 'card', 4000)
    await sent(card.id!)
    // Regra atual: cartão em análise não impede um Pix.
    const pix = await start(p.hash, 'pix', 4000)
    expect(pix).toMatchObject({ cents: 4000, ready: false })
    const before = await p.charges()
    expect(before.map((c) => c.protection)).toEqual([null, null])
    expect(before[0].intent_id).not.toBeNull()
    expect(before[1].intent_id).toBe(before[0].intent_id)

    await protectPayments(p.id, 'online')
    expect(await p.charges()).toEqual(before)
    expect(await start(p.hash, 'pix', 4000)).toEqual({ error: 'waiting' })
    expect(await start(await p.join(), 'pix', 1)).toEqual({ error: 'waiting' })
    await move(card.id!, 'refused')
    expect(await start(p.hash, 'pix', 100)).toEqual({ error: 'waiting' })
    await move(pix.id!, 'refused')
    expect(await start(p.hash, 'pix', 100)).toMatchObject({ cents: 100 })
  })

  it('reverter uma decisão devolve a reserva sem esbarrar na cobrança nova da sessão', async () => {
    const p = await place('online')
    const first = await start(p.hash, 'card', 1000)
    await getDb().execute(sql`select private.move_charge(${first.id!}, 'uncertain', 'screen')`)
    await getDb().execute(sql`select private.move_charge(${first.id!}, 'not_charged', 'manual', 'decision')`)
    expect(await start(p.hash, 'card', 1000)).toMatchObject({ cents: 1000, ready: false })
    await getDb().execute(sql`select private.move_charge(${first.id!}, 'uncertain', 'manual', 'reverted')`)
    expect((await p.charges()).map((c) => c.status)).toEqual(['creating', 'creating'])
  })
})

describe('o que o cliente lê', () => {
  it('a tentativa da própria sessão, o disponível e o aviso de outro pagamento', async () => {
    const p = await place('online')
    const friend = await p.join()
    expect(await tabView(p.hash)).toMatchObject({ attempt: null, available: 4000, otherPayment: false })
    const { id } = await start(p.hash, 'card', 1000)
    await move(id!, 'uncertain')
    expect(await tabView(p.hash)).toMatchObject({ total: 4000, paid: 0, charge: null,
      attempt: { kind: 'card', cents: 1000, state: 'uncertain', manual: false }, available: 3000, otherPayment: false })
    expect(await tabView(friend)).toMatchObject({ attempt: null, available: 3000, otherPayment: true })
    await p.age(31)
    expect((await tabView(p.hash)).attempt).toMatchObject({ manual: true })
  })

  it('o aviso em tempo real muda quando a tentativa de outra pessoa aparece', async () => {
    const p = await place('online')
    const friend = await p.join()
    const feed = () => one<{ calling: boolean; rev: string; attempt: unknown; available: number; otherPayment: boolean }>(
      sql`select private.customer_feed(${friend}) as r`)
    const before = await feed()
    expect(before).toMatchObject({ calling: false, attempt: null, available: 4000, otherPayment: false })
    await start(p.hash, 'pix', 1000)
    const after = await feed()
    expect(after).toMatchObject({ available: 3000, otherPayment: true })
    expect(after.rev).not.toBe(before.rev)
  })

  it('com a proteção desligada, os campos novos não avisam nada', async () => {
    const p = await place()
    await start(p.hash, 'pix', 1000)
    expect(await tabView(p.hash)).toMatchObject({ attempt: null, available: 4000, otherPayment: false })
  })

  it('no delivery, a mesma regra e os mesmos campos', async () => {
    const id = await newEstablishment()
    const [{ queue_code: code }] = await root`update public.establishments set delivery_enabled = true, delivery_fee_cents = 500 where id = ${id} returning queue_code`
    const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
    const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
    expect(await saveAccount(await member(id, 'owner'), id, tokens)).toBe('ok')
    await protectPayments(id, 'online')
    const token = newToken()
    const order = await placeDelivery(code, {
      key: randomUUID(), name: 'Ana', whatsapp: `739${Math.floor(10_000_000 + Math.random() * 89_999_999)}`, address: 'Rua do Porto, 12', reference: '',
      point: null, pay: 'online', changeFor: null, note: '', items: [{ productId: product.id, quantity: 1, optionIds: [] }],
    }, token)
    if ('error' in order) throw new Error(order.error)
    const hash = hashToken(token)
    const key = randomUUID()
    const first = await start(hash, 'card', 4500, key, order.id)
    await move(first.id!, 'uncertain')
    expect(await start(hash, 'pix', 4500, null, order.id)).toEqual({ error: 'waiting' })
    const track = () => one<View & { due: number }>(sql`select private.delivery_track(${code}, ${hash}, ${order.id}) as r`)
    expect(await track()).toMatchObject({ due: 4500, attempt: { kind: 'card', cents: 4500, state: 'uncertain' }, available: 0, otherPayment: false })
    // Paga, a comanda fecha; a repetição com a mesma chave ainda devolve a cobrança original.
    await move(first.id!, 'approved')
    expect(await start(hash, 'card', 4500, key, order.id)).toMatchObject({ id: first.id, repeat: true, state: 'approved' })
  })
})

describe('isolamento e acesso (RF-24, RNF-05)', () => {
  it('a cobrança de um estabelecimento não reserva nada em outro', async () => {
    const a = await place('online')
    const b = await place('online')
    await start(a.hash)
    expect(await start(b.hash)).toMatchObject({ cents: 4000 })
    expect((await a.intents())).toHaveLength(1)
  })

  it('a aplicação não lê nem grava parcelas, e as funções novas não são executáveis por ela', async () => {
    const p = await place('online')
    for (const table of ['payment_intents', 'payment_intent_sessions']) {
      expect(await errorCode(asUser(p.owner, sql.raw(`select * from public.${table}`)))).toBe('42501')
      expect(await errorCode(app.unsafe(`select * from public.${table}`))).toBe('42501')
    }
    for (const call of ['private.own_charges(gen_random_uuid(), gen_random_uuid())', 'private.payment_view(gen_random_uuid(), gen_random_uuid())',
      'private.intent_for(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1)', 'private.lock_sale(gen_random_uuid())']) {
      expect(await errorCode(app.unsafe(`select ${call}`)), call).toBe('42501')
      expect(await errorCode(asUser(p.owner, sql.raw(`select ${call}`))), call).toBe('42501')
    }
  })
})

const typed = (cents: number, key?: string) => ({ kind: 'card', parts: 1, cents, key, token: 'tok_teste_123', method: 'master', type: 'credit_card', document: { type: 'CPF', number: '12345678909' } })
const pay = async (hash: string, body: object, order?: { id: string }) => (await startPayment(hash, body, order)).result
const latest = (): FakeOrder => mp.orders[mp.orders.length - 1]
const payments = async (tab: string) => (await root`select amount_cents from public.payments where tab_id = ${tab} and voided_at is null`).map((r) => r.amount_cents)

describe.each([undefined, 'online'] as const)('pedido repetido pelo app (nível %s)', (level) => {
  it('cartão parcial aprovado cuja resposta se perdeu: a repetição responde ok, com 1 ordem e 1 pagamento', async () => {
    const p = await place(level)
    const key = randomUUID()
    const before = mp.orders.length
    expect(await pay(p.hash, typed(1000, key))).toBe('ok')
    expect(await pay(p.hash, typed(1000, key))).toBe('ok')
    expect(mp.orders.length).toBe(before + 1)
    expect(await payments(p.tabId)).toEqual([1000])
  })

  it('a mesma chave com outro valor ou meio responde invalid', async () => {
    const p = await place(level)
    const key = randomUUID()
    expect(await pay(p.hash, typed(1000, key))).toBe('ok')
    const before = mp.orders.length
    expect(await pay(p.hash, typed(1001, key))).toBe('invalid')
    expect(await pay(p.hash, { kind: 'pix', cents: 1000, key })).toBe('invalid')
    expect(mp.orders.length).toBe(before)
  })

  it('o resultado repetido segue o estado da cobrança original', async () => {
    const p = await place(level)
    const again = async (body: object, expected: string) => {
      const before = mp.orders.length
      expect(await pay(p.hash, body)).toBe(expected)
      expect(mp.orders.length).toBe(before)
    }
    const pix = { kind: 'pix', cents: 500, key: randomUUID() }
    expect(await pay(p.hash, pix)).toBe('ok')
    await again(pix, 'ok')
    const [{ id }] = await root`select id from public.online_charges where tab_id = ${p.tabId}`
    await move(id, 'expired')
    await again(pix, 'refused')

    mp.state.card = 'lost'
    const lost = typed(500, randomUUID())
    expect(await pay(p.hash, lost)).toBe('unknown')
    mp.state.card = 'paid'
    await again(lost, 'unknown')
  })

  it('cartão em análise repetido continua em análise; recusado, só uma chave nova tenta de novo', async () => {
    const p = await place(level)
    mp.state.card = 'review'
    const reviewed = typed(1000, randomUUID())
    expect(await pay(p.hash, reviewed)).toBe('review')
    expect(await pay(p.hash, reviewed)).toBe('review')
    mp.state.card = 'paid'
    mp.set(latest(), 'failed', 'failed')
    await move((await p.charges())[0].id, 'refused')
    expect(await pay(p.hash, reviewed)).toBe('refused')
    expect(await pay(p.hash, typed(1000, randomUUID()))).toBe('ok')
  })
})

describe('entrada e transação', () => {
  it('pedido sem chave continua aceito e chave que não é uuid é recusada', async () => {
    const p = await place('online')
    expect(await pay(p.hash, { kind: 'pix', cents: 1000, key: 'abc' })).toBe('invalid')
    expect(await pay(p.hash, { kind: 'pix', cents: 1000 })).toBe('ok')
    expect((await p.charges())[0].request_key).toBeNull()
  })

  it('o que passa do disponível volta como changed, sem gravar nem chamar o Mercado Pago', async () => {
    const p = await place('online')
    expect(await pay(p.hash, { kind: 'pix', cents: 2000 })).toBe('ok')
    const friend = await p.join()
    const before = mp.orders.length
    expect(await pay(friend, { kind: 'pix', cents: 4000 })).toBe('changed')
    expect(mp.orders.length).toBe(before)
    expect(await p.charges()).toHaveLength(1)
  })

  it('com o Mercado Pago parado por 5 s, outra sessão trava a mesma comanda', async () => {
    const p = await place('online')
    const friend = await p.join()
    mp.state.delay = 5_000
    try {
      const slow = pay(p.hash, { kind: 'pix', cents: 1000, key: randomUUID() })
      await vi.waitFor(async () => expect(await p.charges()).toHaveLength(1))
      await root.begin(async (tx) => { await tx`select 1 from public.tabs where id = ${p.tabId} for update nowait` })
      const began = Date.now()
      expect(await start(friend, 'pix', 1000)).toMatchObject({ cents: 1000 })
      expect(Date.now() - began).toBeLessThan(2_000)
      expect(await slow).toBe('ok')
    } finally {
      mp.state.delay = 0
    }
  })
})

const MIXES: [string, (i: number) => Kind][] = [['só Pix', () => 'pix'], ['só cartão', () => 'card'], ['misturados', (i) => i % 2 ? 'card' : 'pix']]
const request = (kind: Kind, cents: number) => kind === 'card' ? typed(cents, randomUUID()) : { kind, cents, key: randomUUID() }
const unresolved = async (tab: string) => Array.from(await root`select amount_cents from public.online_charges
  where tab_id = ${tab} and status in ('creating', 'pending')`).map((r) => r.amount_cents as number)
const openOrders = (from: number) => mp.orders.slice(from).filter((o) => ['action_required', 'processing', 'created'].includes(o.status))

describe.each(MIXES)('10 pedidos simultâneos, %s, 20 vezes (RF-05, RF-02)', (_, kindOf) => {
  // O cartão fica em análise: aprovado na hora, ele liberaria a sessão para pagar de novo, o que é permitido.
  beforeAll(() => { mp.state.card = 'review' })
  afterAll(() => { mp.state.card = 'paid' })

  it('na mesma sessão, deixam 1 cobrança não resolvida e 1 ordem', async () => {
    for (let run = 0; run < 20; run++) {
      const p = await place('online')
      const from = mp.orders.length
      await Promise.all(Array.from({ length: 10 }, (_, i) => pay(p.hash, request(kindOf(i), 1000))))
      expect(await unresolved(p.tabId)).toEqual([1000])
      expect(openOrders(from)).toHaveLength(1)
    }
  }, 180_000)

  it('em sessões independentes, nunca reservam acima do total', async () => {
    for (let run = 0; run < 20; run++) {
      const p = await place('online')
      const guests = [p.hash]
      while (guests.length < 10) guests.push(await p.join())
      const from = mp.orders.length
      const results = await Promise.all(guests.map((hash, i) => pay(hash, request(kindOf(i), 1500))))
      // Cabem 2 de R$ 15,00 em R$ 40,00: os outros 8 passam do disponível.
      expect(results.filter((r) => r === 'changed')).toHaveLength(8)
      expect(await unresolved(p.tabId)).toEqual([1500, 1500])
      expect(openOrders(from)).toHaveLength(2)
    }
  }, 180_000)
})

describe.each([undefined, 'online', 'completa'] as const)('cobrança contra recebimento presencial, nível %s (RNF-01)', (level) => {
  it('100 repetições sem deadlock, e a cobrança nova cabe no que falta', async () => {
    const p = await place(level)
    for (let i = 0; i < 100; i++) {
      const t = await p.table(i + 2)
      const online = () => start(t.hash)
      const counter = async () => (await asUser(p.owner, sql`select public.add_payment(${t.tabId}, 'cash', 1000, ${randomUUID()}) as r`))[0].r as string
      const [started, received] = i % 2
        ? await Promise.all([online(), counter()])
        : (await Promise.all([counter(), online()])).reverse() as [Started, string]
      // Antes do recebimento, o total; depois dele, o que sobrou.
      expect([3000, 4000]).toContain(started.cents)
      // Em `completa`, o Pix que chegou primeiro reservou o total, e o caixa não o recebe de novo (RF-06).
      expect(received).toBe(level === 'completa' && started.cents === 4000 ? 'bad' : 'ok')
      expect(await unresolved(t.tabId)).toEqual([started.cents])
    }
  }, 180_000)
})
