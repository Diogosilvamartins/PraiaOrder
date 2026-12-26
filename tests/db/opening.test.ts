import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import { DEFAULT_DONENESS, DONENESS } from '@/features/orders/doneness'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, root } from './helpers'

const call = async (query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r
const at = async (id: string, moment: string) =>
  (await root`select private.is_open(${id}, ${moment}::timestamptz) as open, private.next_opening(${id}, ${moment}::timestamptz) as next`)[0]

let id: string, hash: string, beef: string, water: string
beforeEach(async () => {
  id = await newEstablishment()
  hash = randomUUID()
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  beef = (await root`insert into public.products (establishment_id, category_id, name, price_cents, asks_doneness) values (${id}, ${category.id}, 'Picanha', 9000, true) returning id`)[0].id
  water = (await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Água', 500) returning id`)[0].id
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning qr_token`
  await call(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null}) as r`)
  await identifyCustomer(hash)
})
const order = (productId: string, quantity = 1, doneness?: string, key = randomUUID()) =>
  call(sql`select private.place_order(${hash}, ${key}::uuid, ${JSON.stringify([{ productId, quantity, optionIds: [], doneness }])}::jsonb, '') as r`)
const count = async () => (await root`select count(*)::int as n from public.orders where establishment_id = ${id}`)[0].n

describe('horário de funcionamento', () => {
  it('desligado está sempre aberto; ligado segue o relógio da Bahia e diz quando abre', async () => {
    expect(await at(id, '2026-12-25T03:00-03:00')).toEqual({ open: true, next: null })
    await root`update public.establishments set hours_enabled = true where id = ${id}`
    await root`insert into public.opening_hours values (${id}, 5, '09:00', '18:00'), (${id}, 1, '10:00', '18:00')`
    // 25/12/2026 é sexta.
    expect(await at(id, '2026-12-25T08:59-03:00')).toEqual({ open: false, next: { days: 0, weekday: 5, time: '09:00' } })
    expect(await at(id, '2026-12-25T12:00Z')).toEqual({ open: true, next: null })
    expect((await at(id, '2026-12-25T17:59-03:00')).open).toBe(true)
    expect(await at(id, '2026-12-25T18:00-03:00')).toEqual({ open: false, next: { days: 3, weekday: 1, time: '10:00' } })
  })
  it('quem fecha depois da meia-noite continua aberto na madrugada', async () => {
    await root`update public.establishments set hours_enabled = true where id = ${id}`
    await root`insert into public.opening_hours values (${id}, 6, '18:00', '02:00')`
    expect((await at(id, '2026-12-26T23:30-03:00')).open).toBe(true)
    expect((await at(id, '2026-12-27T01:59-03:00')).open).toBe(true)
    expect((await at(id, '2026-12-27T02:00-03:00')).open).toBe(false)
    expect((await at(id, '2026-12-26T01:00-03:00')).open).toBe(false)
  })
  it('fechado não recebe pedido, mas a repetição de um envio que chegou antes continua valendo', async () => {
    const key = randomUUID()
    expect(await order(water, 1, undefined, key)).toEqual({ number: 1 })
    await root`update public.establishments set hours_enabled = true where id = ${id}`
    expect(await order(water)).toEqual({ error: 'closed' })
    expect(await order(water, 1, undefined, key)).toEqual({ number: 1 })
    expect(await count()).toBe(1)
  })
  it('pausado não recebe pedido, mesmo dentro do horário, e não promete hora de abrir', async () => {
    await root`update public.establishments set accepting_orders = false, hours_enabled = true where id = ${id}`
    await root`insert into public.opening_hours select ${id}, d, '00:00', '00:00' from generate_series(0, 6) d`
    expect(await at(id, '2026-12-25T12:00Z')).toEqual({ open: false, next: null })
    expect(await order(water)).toEqual({ error: 'closed' })
  })
  it('só o dono e o gerente do próprio lugar mudam os horários', async () => {
    const insert = (user: string) => asUser(user, sql`insert into public.opening_hours values (${id}, 1, '09:00', '18:00')`)
    expect(await errorCode(insert(await member(id, 'waiter')))).toBe('42501')
    expect(await errorCode(insert(await member(await newEstablishment(), 'owner')))).toBe('42501')
    await insert(await member(id, 'manager'))
    expect(await asUser(await member(await newEstablishment(), 'owner'), sql`select * from public.opening_hours where establishment_id = ${id}`)).toEqual([])
  })
})

describe('pedido mínimo e ponto da carne', () => {
  it('o pedido mínimo saiu de uso: quem tinha ligado não barra mais ninguém', async () => {
    await root`update public.establishments set min_order_enabled = true, min_order_cents = 1500 where id = ${id}`
    expect(await order(water)).toEqual({ number: 1 })
  })
  it('carne exige um ponto da lista, e os outros itens ignoram o que vier', async () => {
    expect((await root`select private.doneness_points() as r`)[0].r).toEqual([...DONENESS])
    expect(DONENESS).toContain(DEFAULT_DONENESS)
    expect(await order(beef)).toEqual({ error: 'doneness' })
    expect(await order(beef, 1, 'Cru')).toEqual({ error: 'doneness' })
    await order(beef, 1, 'Mal passada')
    await order(water, 1, 'Mal passada')
    const items = await root`select product_name, doneness from public.order_items where establishment_id = ${id}`
    expect(Object.fromEntries(items.map((i) => [i.product_name, i.doneness]))).toEqual({ Picanha: 'Mal passada', Água: null })
  })
})
