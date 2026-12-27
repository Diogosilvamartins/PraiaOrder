/**
 * Compatibilidade com o app anterior (T05, RNF-03 e RNF-14): as funções do banco, com as assinaturas e a
 * sequência que ele usa, respondem o mesmo com a chave de proteção ausente.
 * Toda fase com migração mantém este arquivo verde sem editar asserções.
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import { asUser, identifyCustomer, member, newEstablishment, root } from './helpers'

const call = async <T = unknown>(query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r as T
const staff = async (user: string, query: ReturnType<typeof sql>) => (await asUser(user, query))[0].r

type Started = { id?: string; establishment?: string; cents?: number; ready?: boolean; url?: string | null; error?: string }

// As funções `charge_*` não devolvem nada ao app, que só espera por elas.
// As mesmas chamadas de `charges.ts`, `account.ts`, `staff.ts`, `pdv.ts` e `delivery.ts`.
const startCharge = (hash: string, kind: 'pix' | 'card' = 'pix', cents: number | null = null, order: string | null = null, parts = 1) =>
  call<Started>(sql`select private.start_charge(${hash}, ${parts}, ${kind}, ${order}::uuid, ${cents}::integer) as r`)
const chargeCreated = (id: string, order: string, code: string | null) => call(sql`select private.charge_created(${id}, ${order}, ${code}, ${null}) as r`)
const chargePaid = (id: string) => call(sql`select private.charge_paid(${id}) as r`)
const chargeFailed = (id: string) => call(sql`select private.charge_failed(${id}) as r`)
const chargeEnded = (id: string) => call(sql`select private.charge_ended(${id}) as r`)
const claim = async (est: string | null, hash: string | null) => Array.from(await getDb().execute(sql`
  select id, establishment_id, order_id, cents from private.claim_charges(${est}::uuid, ${hash}::text)`)).map((r) => ({ ...r }))
const customerTab = (hash: string) => call<{ paid: number; total: number; charge: unknown } | null>(sql`select private.customer_tab(${hash}) as r`)
const sessionPaid = (hash: string) => call<boolean>(sql`select private.session_paid(${hash}) as r`)
const addPayment = (user: string, tab: string, cents: number, key: string = randomUUID()) =>
  staff(user, sql`select public.add_payment(${tab}, ${'cash'}, ${cents}, ${key}, ${null}, ${null}) as r`)
const removeAccount = (user: string, est: string) => staff(user, sql`select public.remove_payment_account(${est}) as r`)
const saveAccount = (user: string, est: string, mpUser = '9') =>
  staff(user, sql`select public.save_payment_account(${est}, ${mpUser}, ${'cifrado'}, ${'cifrado'}, ${new Date(Date.now() + 90 * 86_400_000).toISOString()}, ${null}) as r`)

async function place() {
  const id = await newEstablishment()
  const owner = await member(id, 'owner')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning id, qr_token`
  const items = JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])
  const join = async () => {
    const hash = randomUUID()
    await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
    await identifyCustomer(hash)
    return hash
  }
  const seat = async () => {
    const hash = await join()
    await getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${items}::jsonb, '')`)
    const [{ id: tabId }] = await root`select id from public.tabs where establishment_id = ${id} and status = 'open'`
    return { hash, tabId: tabId as string }
  }
  const payments = async () => Array.from(await root`select method, amount_cents, charge_id from public.payments where establishment_id = ${id} order by created_at`).map((r) => ({ ...r }))
  const status = async (chargeId: string) => (await root`select status from public.online_charges where id = ${chargeId}`)[0].status as string
  return { id, owner, spot: spot.id as string, items, join, seat, payments, status }
}

async function connected() {
  const p = await place()
  expect(await saveAccount(p.owner, p.id)).toBe('ok')
  return { ...p, ...(await p.seat()) }
}

describe('estrutura que o app anterior usa', () => {
  const columns = async (table: string) => (await root`select column_name from information_schema.columns
    where table_schema = 'public' and table_name = ${table}`).map((r) => r.column_name as string)

  it('nenhuma coluna removida ou renomeada', async () => {
    expect(await columns('online_charges')).toEqual(expect.arrayContaining(['id', 'establishment_id', 'tab_id', 'session_id', 'amount_cents',
      'status', 'mp_order_id', 'qr_code', 'expires_at', 'checked_at', 'created_at', 'kind', 'checkout_url']))
    expect(await columns('payments')).toEqual(expect.arrayContaining(['id', 'establishment_id', 'tab_id', 'method', 'card_kind', 'amount_cents',
      'request_key', 'created_by', 'created_at', 'voided_at', 'voided_by', 'charge_id', 'payer_id', 'received_cents']))
    expect(await columns('payment_accounts')).toEqual(expect.arrayContaining(['establishment_id', 'mp_user_id', 'access_token', 'refresh_token',
      'expires_at', 'connected_at', 'connected_by', 'refresh_claimed_at', 'public_key']))
  })

  it.each([
    'private.start_charge(text, integer, text, uuid, integer, uuid)', 'private.charge_created(uuid, text, text, text)', 'private.charge_paid(uuid)',
    'private.charge_failed(uuid)', 'private.charge_ended(uuid)', 'private.claim_charges(uuid, text)', 'private.customer_tab(text)',
    'private.session_paid(text)', 'private.delivery_track(text, text, uuid)', 'private.payment_token(uuid)',
    'public.add_payment(uuid, text, integer, uuid, uuid, integer)', 'public.delivery_step(uuid, text, uuid, text)',
    'public.pdv_sale(uuid, uuid, jsonb, text, uuid, text, text, integer, boolean)', 'public.remove_payment_account(uuid)',
    'public.save_payment_account(uuid, text, text, text, timestamp with time zone, text)',
  ])('%s continua existindo, sem segunda versão', async (signature) => {
    const [row] = await root`select count(*)::int as n, bool_or(p.oid = to_regprocedure(${signature})) as same
      from pg_proc p join pg_proc w on w.oid = to_regprocedure(${signature}) and w.pronamespace = p.pronamespace and w.proname = p.proname`
    expect({ ...row }).toEqual({ n: 1, same: true })
  })
})

describe('criar, registrar a ordem, consultar e confirmar', () => {
  it('Pix: mesmas respostas do começo ao fim', async () => {
    const p = await connected()
    const started = await startCharge(p.hash)
    expect(started).toEqual({ id: expect.any(String), establishment: p.id, cents: 4000, ready: false })
    const id = started.id!
    expect(await p.status(id)).toBe('creating')
    expect(await claim(p.id, null)).toEqual([])
    expect((await customerTab(p.hash))!.charge).toBeNull()

    const order = randomUUID()
    await chargeCreated(id, order, 'codigo')
    expect(await p.status(id)).toBe('pending')
    expect((await customerTab(p.hash))!.charge).toEqual({ kind: 'pix', code: 'codigo', url: null, cents: 4000 })
    expect(await startCharge(p.hash)).toEqual({ id, establishment: p.id, cents: 4000, ready: true, url: null })

    expect(await claim(p.id, null)).toEqual([{ id, establishment_id: p.id, order_id: order, cents: 4000 }])
    expect(await claim(p.id, null)).toEqual([])
    await root`update public.online_charges set checked_at = null where id = ${id}`
    expect(await claim(null, p.hash)).toEqual([{ id, establishment_id: p.id, order_id: order, cents: 4000 }])

    await chargePaid(id)
    await chargePaid(id)
    expect(await p.status(id)).toBe('paid')
    expect(await p.payments()).toEqual([{ method: 'pix', amount_cents: 4000, charge_id: id }])
    expect(await sessionPaid(p.hash)).toBe(true)
    expect(await claim(p.id, null)).toEqual([])
  })

  it('cartão: em análise espera; aprovado na hora fecha a comanda', async () => {
    const p = await connected()
    const { id } = await startCharge(p.hash, 'card', 4000)
    // Envio ainda sem resposta: outro cartão da mesma sessão espera.
    expect(await startCharge(p.hash, 'card', 4000)).toEqual({ error: 'waiting' })
    await chargeCreated(id!, randomUUID(), null)
    expect((await customerTab(p.hash))!.charge).toEqual({ kind: 'card', code: null, url: null, cents: 4000 })
    expect(await startCharge(p.hash, 'card', 4000)).toEqual({ id, establishment: p.id, cents: 4000, ready: true, url: null })
    await chargePaid(id!)
    expect(await p.payments()).toEqual([{ method: 'card', amount_cents: 4000, charge_id: id }])
    expect(await startCharge(p.hash, 'card', 4000)).toEqual({ error: 'session' })
  })

  it('recusas de sempre: sessão, sem conta, outra pessoa pagando, comanda paga e excesso de tentativas', async () => {
    expect(await startCharge(randomUUID())).toEqual({ error: 'session' })
    const bare = await place()
    expect(await startCharge((await bare.seat()).hash)).toEqual({ error: 'off' })

    const p = await connected()
    const friend = await p.join()
    await startCharge(p.hash)
    expect(await startCharge(friend)).toEqual({ error: 'waiting' })
    // Depois de 10 minutos, a reserva de outra sessão deixa de contar (regra atual, com a chave ausente).
    await root`update public.online_charges set created_at = created_at - interval '11 minutes' where establishment_id = ${p.id}`
    const late = await startCharge(friend)
    expect(late).toMatchObject({ cents: 4000, ready: false })
    await chargeEnded(late.id!)
    for (let i = 0; i < 20; i++) {
      const next = await startCharge(p.hash, 'pix', 100)
      if (next.id) await chargeEnded(next.id)
    }
    expect(await startCharge(p.hash, 'pix', 100)).toEqual({ error: 'too_many' })
    await addPayment(p.owner, p.tabId, 4000)
    expect(await startCharge(p.hash)).toEqual({ error: 'session' })
  })
})

describe('encerrar', () => {
  it('charge_ended encerra em criação ou aguardando, e a confirmação tardia ainda entra', async () => {
    const p = await connected()
    const first = (await startCharge(p.hash)).id!
    await chargeEnded(first)
    expect(await p.status(first)).toBe('ended')
    const second = (await startCharge(p.hash)).id!
    expect(second).not.toBe(first)
    await chargeCreated(second, randomUUID(), 'codigo')
    await chargeEnded(second)
    expect(await p.status(second)).toBe('ended')
    expect((await customerTab(p.hash))!.charge).toBeNull()
    await chargePaid(second)
    expect(await p.status(second)).toBe('paid')
    await chargeEnded(second)
    expect(await p.status(second)).toBe('paid')
    expect(await p.payments()).toHaveLength(1)
  })

  it('charge_failed só encerra 15 minutos depois do prazo', async () => {
    const p = await connected()
    const id = (await startCharge(p.hash)).id!
    await chargeCreated(id, randomUUID(), 'codigo')
    await root`update public.online_charges set expires_at = now() - interval '14 minutes' where id = ${id}`
    await chargeFailed(id)
    expect(await p.status(id)).toBe('pending')
    await root`update public.online_charges set expires_at = now() - interval '16 minutes' where id = ${id}`
    await chargeFailed(id)
    expect(await p.status(id)).toBe('ended')
  })

  // Única mudança de resposta prevista (RNF-03, CT-06): outra conta agora recebe `pix_open` (RF-22).
  it('a conta não sai com Pix em aberto; só a mesma conta reconecta', async () => {
    const p = await connected()
    const id = (await startCharge(p.hash)).id!
    expect(await removeAccount(p.owner, p.id)).toBe('pix_open')
    expect(await saveAccount(p.owner, p.id, 'outra-conta')).toBe('pix_open')
    expect(await saveAccount(p.owner, p.id)).toBe('ok')
    await chargeEnded(id)
    expect(await removeAccount(p.owner, p.id)).toBe('ok')
  })
})

describe('receber, entregar e vender com Pix em aberto', () => {
  it('a equipe recebe até o que falta, sem descontar o Pix', async () => {
    const p = await connected()
    const id = (await startCharge(p.hash)).id!
    await chargeCreated(id, randomUUID(), 'codigo')
    const key = randomUUID()
    expect(await addPayment(p.owner, p.tabId, 4001)).toBe('bad')
    expect(await addPayment(p.owner, p.tabId, 1000, key)).toBe('ok')
    expect(await addPayment(p.owner, p.tabId, 1000, key)).toBe('ok')
    expect(await addPayment(p.owner, p.tabId, 3000)).toBe('closed')
    expect(await addPayment(p.owner, p.tabId, 1)).toBe('stale')
    // O Pix que cai depois continua registrado.
    await chargePaid(id)
    expect((await p.payments()).map((x) => x.amount_cents)).toEqual([1000, 3000, 4000])
  })

  it('a entrega concluída recebe na porta o valor inteiro', async () => {
    const p = await place()
    await saveAccount(p.owner, p.id)
    const [e] = await root`update public.establishments set delivery_enabled = true, delivery_fee_cents = 500, lat = -14.277, lng = -38.996
      where id = ${p.id} returning queue_code`
    const hash = randomUUID()
    const placed = await call<{ id: string }>(sql`select private.place_delivery(${e.queue_code}, ${hash}, ${randomUUID()}::uuid,
      ${JSON.stringify({ name: 'Ana', whatsapp: '73999990000', address: 'Rua do Porto, 12', reference: '', lat: -14.277, lng: -38.996, pay: 'online' })}::jsonb,
      ${p.items}::jsonb, ${''}) as r`)
    const track = () => call<{ charge: unknown; due: number; paid: number }>(sql`select private.delivery_track(${e.queue_code}, ${hash}, ${placed.id}) as r`)
    const started = await startCharge(hash, 'pix', null, placed.id)
    expect(started).toEqual({ id: expect.any(String), establishment: p.id, cents: 4500, ready: false })
    await chargeCreated(started.id!, randomUUID(), 'codigo')
    expect(await track()).toMatchObject({ due: 4500, paid: 0, charge: { kind: 'pix', code: 'codigo', url: null, cents: 4500 } })

    const courier = await member(p.id, 'courier')
    const step = (name: string, method: string | null = null) => staff(courier, sql`select public.delivery_step(${placed.id}, ${name}, ${null}, ${method}) as r`)
    await root`update public.orders set status = 'ready' where id = ${placed.id}`
    expect(await step('take')).toBe('ok')
    expect(await step('done')).toBe('unpaid')
    expect(await step('done', 'cash')).toBe('ok')
    expect(await step('done', 'cash')).toBe('stale')
    expect(await p.payments()).toEqual([{ method: 'cash', amount_cents: 4500, charge_id: null }])
  })

  it('a venda do PDV na mesa recebe e fecha a comanda', async () => {
    const p = await connected()
    await startCharge(p.hash)
    expect(await staff(p.owner, sql`select public.open_cash(${p.id}, ${0}) as r`)).toBe('ok')
    const sale = (cents: number) => staff(p.owner, sql`select public.pdv_sale(${p.id}, ${randomUUID()}, ${p.items}::jsonb, ${''}, ${p.spot}::uuid,
      ${''}, ${'cash'}::text, ${cents}, ${false}) as r`)
    expect(await sale(1)).toEqual({ error: 'price' })
    // Recebe só o que a venda soma; o pedido anterior segue em aberto.
    expect(await sale(4000)).toEqual({ number: expect.any(Number), cents: 4000, closed: false })
    expect((await p.payments()).map((x) => x.amount_cents)).toEqual([4000])
    expect(await addPayment(p.owner, p.tabId, 4000)).toBe('closed')
  })
})
