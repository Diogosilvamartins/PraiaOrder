import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import { asUser, errorCode, member, newEstablishment, root } from './helpers'

const call = async (query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r
const staff = async (user: string, query: ReturnType<typeof sql>) => (await asUser(user, query))[0].r

async function makePlace() {
  const id = await newEstablishment()
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [food] = await root`insert into public.products (establishment_id, category_id, name, price_cents, station) values (${id}, ${category.id}, 'Isca', 4000, 'kitchen') returning id`
  const [drink] = await root`insert into public.products (establishment_id, category_id, name, price_cents, station) values (${id}, ${category.id}, 'Mate', 600, 'bar') returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning qr_token`
  const hash = randomUUID()
  await call(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null}) as r`)
  const order = async () => {
    const items = JSON.stringify([food.id, drink.id].map((productId) => ({ productId, quantity: 1, optionIds: [] })))
    await call(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${items}::jsonb, '') as r`)
    const [o] = await root`select id from public.orders where establishment_id = ${id} order by number desc limit 1`
    return o.id as string
  }
  const roles = ['owner', 'manager', 'waiter', 'cashier', 'kitchen', 'bar'] as const
  const people = Object.fromEntries(await Promise.all(roles.map(async (r) => [r, await member(id, r)]))) as Record<(typeof roles)[number], string>
  return { id, hash, order, ...people }
}

const status = async (id: string) => (await root`select status from public.orders where id = ${id}`)[0].status
const decide = (user: string, id: string, ok = true) => staff(user, sql`select public.decide_order(${id}, ${ok}) as r`)
const prepare = (user: string, id: string, station: string, step: string) => staff(user, sql`select public.prepare_order(${id}, ${station}, ${step}) as r`)
const deliver = (user: string, id: string, station: string) => staff(user, sql`select public.deliver_order(${id}, ${station}) as r`)
const feed = (user: string, id: string) => staff(user, sql`select public.staff_feed(${id}) as r`) as Promise<{ rev: string; alerts: string[] } | null>

let a: Awaited<ReturnType<typeof makePlace>>
let b: Awaited<ReturnType<typeof makePlace>>
beforeAll(async () => { a = await makePlace(); b = await makePlace() })

describe('aprovação', () => {
  it('só dono, gerente e garçom do próprio lugar decidem, e só uma vez', async () => {
    const id = await a.order()
    for (const user of [a.kitchen, a.bar, a.cashier, b.waiter, b.owner]) expect(await decide(user, id)).toBe('forbidden')
    expect(await prepare(a.kitchen, id, 'kitchen', 'preparing')).toBe('stale')
    expect(await decide(a.waiter, id)).toBe('ok')
    expect(await decide(a.waiter, id, false)).toBe('stale')
    expect(await status(id)).toBe('approved')
  })
  it('passado o prazo aprova sozinho e a recusa atrasada não vale; desligado, continua pendente', async () => {
    const id = await a.order()
    await root`update public.orders set created_at = now() - interval '6 minutes' where id = ${id}`
    expect(await decide(a.waiter, id, false)).toBe('stale')
    expect(await status(id)).toBe('approved')
    await root`update public.establishments set auto_approve_enabled = false where id = ${b.id}`
    const other = await b.order()
    await root`update public.orders set created_at = now() - interval '2 hours' where id = ${other}`
    await feed(b.waiter, b.id)
    expect(await status(other)).toBe('pending')
    expect(await decide(b.waiter, other, false)).toBe('ok')
    expect(await status(other)).toBe('cancelled')
  })
})

describe('preparo e entrega', () => {
  it('cada estação mexe só no que é dela e o estado do pedido acompanha', async () => {
    const id = await a.order()
    await decide(a.owner, id)
    expect(await prepare(a.kitchen, id, 'bar', 'ready')).toBe('forbidden')
    expect(await prepare(a.waiter, id, 'bar', 'ready')).toBe('forbidden')
    expect(await deliver(a.waiter, id, 'bar')).toBe('stale')
    expect(await prepare(a.bar, id, 'bar', 'ready')).toBe('ok')
    expect(await status(id)).toBe('preparing')
    expect((await feed(a.waiter, a.id))!.alerts).toContain(`pronto:${id}:bar`)
    expect((await feed(a.kitchen, a.id))!.alerts).toContain(`preparar:${id}:kitchen`)
    expect(await deliver(a.bar, id, 'bar')).toBe('forbidden')
    expect(await deliver(a.waiter, id, 'bar')).toBe('ok')
    expect(await prepare(a.kitchen, id, 'kitchen', 'preparing')).toBe('ok')
    expect(await prepare(a.kitchen, id, 'kitchen', 'preparing')).toBe('stale')
    await prepare(a.kitchen, id, 'kitchen', 'ready')
    expect(await status(id)).toBe('ready')
    await deliver(a.waiter, id, 'kitchen')
    expect(await status(id)).toBe('delivered')
    expect(await staff(a.owner, sql`select public.cancel_order(${id}) as r`)).toBe('stale')
  })
  it('cancelar pedido aprovado é de dono ou gerente e fica na auditoria', async () => {
    const id = await a.order()
    await decide(a.waiter, id)
    expect(await staff(a.waiter, sql`select public.cancel_order(${id}) as r`)).toBe('forbidden')
    expect(await staff(a.manager, sql`select public.cancel_order(${id}) as r`)).toBe('ok')
    const [log] = await root`select count(*)::int as n from public.audit_log where action = 'order.cancelled' and details->>'order_id' = ${id}`
    expect(log.n).toBe(1)
  })
  it('a equipe não altera pedido nem chamada direto na tabela, e a aplicação sem usuário não decide', async () => {
    const id = await a.order()
    expect(await errorCode(asUser(a.owner, sql`update public.orders set status = 'delivered' where id = ${id}`))).toBe('42501')
    expect(await errorCode(asUser(a.owner, sql`update public.order_items set progress = 'ready' where order_id = ${id}`))).toBe('42501')
    expect(await errorCode(asUser(a.owner, sql`insert into public.waiter_calls (establishment_id, spot_id, spot_name) values (${a.id}, ${randomUUID()}, 'x')`))).toBe('42501')
    expect(await errorCode(getDb().execute(sql`select public.decide_order(${id}, true)`))).toBe('42501')
    expect(await errorCode(asUser(a.owner, sql`select private.approve_due(${a.id})`))).toBe('42501')
    expect(await feed(b.owner, a.id)).toBeNull()
  })
})

describe('chamada do garçom', () => {
  it('repetir não duplica; só o salão do próprio lugar atende', async () => {
    const ring = () => call(sql`select private.call_waiter(${a.hash}) as r`)
    expect([await ring(), await ring()]).toEqual(['ok', 'ok'])
    const calls = await root`select id from public.waiter_calls where establishment_id = ${a.id} and resolved_at is null`
    expect(calls.length).toBe(1)
    const resolve = (user: string) => staff(user, sql`select public.resolve_call(${calls[0].id}) as r`)
    expect(await resolve(a.kitchen)).toBe('forbidden')
    expect(await resolve(b.waiter)).toBe('forbidden')
    expect(await asUser(b.owner, sql`select * from public.waiter_calls where establishment_id = ${a.id}`)).toEqual([])
    expect(await resolve(a.waiter)).toBe('ok')
    expect(await resolve(a.waiter)).toBe('stale')
    expect(await call(sql`select private.call_waiter(${randomUUID()}) as r`)).toBe('session')
  })
})
