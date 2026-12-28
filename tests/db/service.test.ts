import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import type { BoardOrder } from '@/features/orders/board'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, root } from './helpers'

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
  await identifyCustomer(hash)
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
type Step = 'pending' | 'preparing' | 'ready' | 'delivered'
const step = (user: string, id: string, station: string, from: Step, forward = true) =>
  staff(user, sql`select public.step_order(${id}, ${station}, ${from}, ${forward}) as r`)
const confirm = (user: string, id: string) => step(user, id, 'kitchen', 'pending')
const reject = (user: string, id: string) => staff(user, sql`select public.reject_order(${id}, 'Lançado por engano') as r`)
const board = async (user: string, id: string) => (await staff(user, sql`select public.order_board(${id}) as r`)) as BoardOrder[]
const feed = (user: string, id: string) => staff(user, sql`select public.staff_feed(${id}) as r`) as Promise<{ rev: string; alerts: string[] } | null>

let a: Awaited<ReturnType<typeof makePlace>>
let b: Awaited<ReturnType<typeof makePlace>>
beforeAll(async () => { a = await makePlace(); b = await makePlace() })

describe('confirmação', () => {
  it('salão, cozinha e bar do próprio lugar confirmam, e só uma vez; recusar é só de dono ou gerente', async () => {
    const id = await a.order()
    for (const user of [a.cashier, b.waiter, b.owner, b.kitchen]) expect(await confirm(user, id)).toBe('forbidden')
    for (const user of [a.kitchen, a.bar, a.cashier, a.waiter, b.owner]) expect(await reject(user, id)).toBe('forbidden')
    expect(await step(a.kitchen, id, 'kitchen', 'preparing')).toBe('stale')
    expect(await confirm(a.kitchen, id)).toBe('ok')
    expect(await confirm(a.waiter, id)).toBe('stale')
    expect(await reject(a.manager, id)).toBe('stale')
    expect(await status(id)).toBe('preparing')
  })
  it('a cozinha não confirma pedido que só tem bar', async () => {
    const id = await a.order()
    await root`delete from public.order_items where order_id = ${id} and station = 'kitchen'`
    expect(await confirm(a.kitchen, id)).toBe('forbidden')
    expect((await feed(a.kitchen, a.id))!.alerts).not.toContain(`novo:${id}`)
    expect((await feed(a.bar, a.id))!.alerts).toContain(`novo:${id}`)
    expect(await confirm(a.bar, id)).toBe('ok')
  })
  it('passado o prazo aprova sozinho e a recusa atrasada não vale; desligado, continua pendente', async () => {
    const id = await a.order()
    await root`update public.orders set waiting_since = now() - interval '6 minutes' where id = ${id}`
    expect(await reject(a.manager, id)).toBe('stale')
    expect(await status(id)).toBe('preparing')
    expect(await step(a.kitchen, id, 'kitchen', 'preparing')).toBe('ok')
    await root`update public.establishments set auto_approve_enabled = false where id = ${b.id}`
    const other = await b.order()
    await root`update public.orders set waiting_since = now() - interval '2 hours' where id = ${other}`
    await feed(b.waiter, b.id)
    expect(await status(other)).toBe('pending')
    expect(await reject(b.manager, other)).toBe('ok')
    expect(await status(other)).toBe('cancelled')
  })
})

describe('preparo e entrega', () => {
  it('cada estação avança só o que é dela e o estado do pedido acompanha', async () => {
    const id = await a.order()
    await confirm(a.owner, id)
    expect((await feed(a.kitchen, a.id))!.alerts).toContain(`preparar:${id}:kitchen`)
    for (const user of [a.kitchen, a.waiter, a.cashier, b.bar]) expect(await step(user, id, 'bar', 'preparing')).toBe('forbidden')
    expect(await step(a.waiter, id, 'bar', 'ready')).toBe('stale')
    expect(await step(a.bar, id, 'bar', 'preparing')).toBe('ok')
    expect(await step(a.bar, id, 'bar', 'preparing')).toBe('stale')
    expect(await status(id)).toBe('preparing')
    expect((await feed(a.waiter, a.id))!.alerts).toContain(`pronto:${id}:bar`)
    expect(await step(a.bar, id, 'bar', 'ready')).toBe('forbidden')
    expect(await step(a.waiter, id, 'bar', 'ready')).toBe('ok')
    await step(a.kitchen, id, 'kitchen', 'preparing')
    expect(await status(id)).toBe('ready')
    await step(a.waiter, id, 'kitchen', 'ready')
    expect(await status(id)).toBe('delivered')
    expect(await staff(a.owner, sql`select public.cancel_order(${id}) as r`)).toBe('stale')
    expect(await step(a.owner, id, 'mesa', 'ready')).toBe('forbidden')
  })
  it('volta etapa por etapa, apaga o horário desfeito e recomeça o prazo', async () => {
    const id = await a.order()
    await confirm(a.waiter, id)
    await step(a.bar, id, 'bar', 'preparing')
    expect(await step(a.kitchen, id, 'kitchen', 'preparing', false)).toBe('busy')
    await step(a.waiter, id, 'bar', 'ready')
    expect(await step(a.bar, id, 'bar', 'delivered', false)).toBe('forbidden')
    expect(await step(a.waiter, id, 'bar', 'delivered', false)).toBe('ok')
    expect(await step(a.waiter, id, 'bar', 'ready', false)).toBe('forbidden')
    expect(await step(a.bar, id, 'bar', 'ready', false)).toBe('ok')
    const [item] = await root`select ready_at, ready_by, delivered_at, delivered_by from public.order_items where order_id = ${id} and station = 'bar'`
    expect(Object.values(item)).toEqual([null, null, null, null])
    await root`update public.orders set waiting_since = now() - interval '1 hour' where id = ${id}`
    expect(await step(a.kitchen, id, 'kitchen', 'preparing', false)).toBe('ok')
    await feed(a.waiter, a.id)
    expect(await status(id)).toBe('pending')
    expect(await step(a.waiter, id, 'kitchen', 'pending', false)).toBe('forbidden')
  })
  it('o quadro diz quem preparou, quem entregou e a que horas, e não abre para outro lugar', async () => {
    const id = await a.order()
    await confirm(a.kitchen, id)
    const read = async () => (await board(a.kitchen, a.id)).find((o) => o.id === id)!
    expect((await read()).waiter).toBeNull()
    await step(a.kitchen, id, 'kitchen', 'preparing')
    await step(a.waiter, id, 'kitchen', 'ready')
    const name = async (user: string) => (await root`select username from public.profiles where user_id = ${user}`)[0].username
    const isca = (await read()).items.find((i) => i.station === 'kitchen')!
    expect([isca.readyBy, isca.deliveredBy]).toEqual([await name(a.kitchen), await name(a.waiter)])
    expect([isca.readyAt, isca.deliveredAt].every((t) => /^\d\d:\d\d$/.test(t!))).toBe(true)
    expect(await board(b.owner, a.id)).toEqual([])
    expect(await errorCode(getDb().execute(sql`select public.order_board(${a.id})`))).toBe('42501')
  })
  it('cancelar pedido aprovado é de dono ou gerente e fica na auditoria', async () => {
    const id = await a.order()
    await confirm(a.waiter, id)
    expect(await staff(a.waiter, sql`select public.cancel_order(${id}, 'Lançado por engano') as r`)).toBe('forbidden')
    expect(await staff(a.manager, sql`select public.cancel_order(${id}, 'Lançado por engano') as r`)).toBe('ok')
    const [log] = await root`select count(*)::int as n from public.audit_log where action = 'order.cancelled' and details->>'order_id' = ${id}`
    expect(log.n).toBe(1)
  })
  it('a equipe não altera pedido nem chamada direto na tabela, e a aplicação sem usuário não decide', async () => {
    const id = await a.order()
    expect(await errorCode(asUser(a.owner, sql`update public.orders set status = 'delivered' where id = ${id}`))).toBe('42501')
    expect(await errorCode(asUser(a.owner, sql`update public.order_items set progress = 'ready' where order_id = ${id}`))).toBe('42501')
    expect(await errorCode(asUser(a.owner, sql`insert into public.waiter_calls (establishment_id, spot_id, spot_name) values (${a.id}, ${randomUUID()}, 'x')`))).toBe('42501')
    expect(await errorCode(getDb().execute(sql`select public.step_order(${id}, 'kitchen', 'pending', true)`))).toBe('42501')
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
  it('o cliente desfaz a chamada da própria mesa, e só dela', async () => {
    for (const hash of [a.hash, b.hash]) await call(sql`select private.call_waiter(${hash}) as r`)
    expect(await call(sql`select private.cancel_call(${a.hash}) as r`)).toBe('ok')
    const left = await root`select establishment_id from public.waiter_calls where establishment_id in (${a.id}, ${b.id}) and resolved_at is null`
    expect(left.map((c) => c.establishment_id)).toEqual([b.id])
    expect(await call(sql`select private.cancel_call(${randomUUID()}) as r`)).toBe('session')
    expect(await errorCode(asUser(a.waiter, sql`select private.cancel_call(${b.hash})`))).toBe('42501')
  })
})
