import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import { hashToken } from '@/features/customer/session'
import { changeEvent, events, saveEvent } from '@/features/events/manage'
import { floorMap, floorWaiters } from '@/features/floor/floor'
import type { FloorSpot } from '@/features/floor/types'
import { readImage } from '@/features/image'
import { act, openCalls, staffFeed } from '@/features/service/staff'
import { storefront } from '@/features/storefront'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, root, uniqueName } from './helpers'

const JPEG = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(200, 7)])
const server = async (query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r
let est: string, owner: string, ana: string, bia: string, table: string, qr: string, product: string
beforeEach(async () => {
  est = await newEstablishment()
  ;[owner, ana, bia] = [await member(est, 'owner'), await member(est, 'waiter'), await member(est, 'waiter')]
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${est}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${est}, ${sector.id}, 'table', '1') returning id, qr_token`
  ;[table, qr] = [spot.id, spot.qr_token]
  const [category] = await root`insert into public.categories (establishment_id, name) values (${est}, 'x') returning id`
  product = (await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${est}, ${category.id}, 'Água', 500) returning id`)[0].id
})
const sit = async () => {
  const hash = hashToken(randomUUID())
  await server(sql`select private.open_customer_session(${qr}, ${hash}, ${null}) as r`)
  await identifyCustomer(hash)
  return hash
}
const call = async (hash: string) => {
  await server(sql`select private.call_waiter(${hash}) as r`)
  return (await root`select id from public.waiter_calls where spot_id = ${table} and resolved_at is null`)[0].id as string
}
const spot = async () => (await floorMap(ana, est))[0].spots[0] as FloorSpot
const rings = async (user: string, id: string) => (await staffFeed(user, est))!.alerts.includes(`chamada:${id}`)
const own = (user: string, waiter: string | null) => act(user, { kind: 'table-waiter', id: table, waiter })

describe('garçom da mesa', () => {
  it('o primeiro que atende fica com a mesa até ela ser liberada', async () => {
    const hash = await sit()
    expect((await spot()).waiter).toBeNull()
    await act(ana, { kind: 'resolve', id: await call(hash) })
    expect((await spot()).waiter?.id).toBe(ana)
    await act(bia, { kind: 'resolve', id: await call(hash) })
    expect((await spot()).waiter?.id).toBe(ana)
    expect(await act(ana, { kind: 'hold', id: table, seen: 'occupied', next: 'free' })).toBe('ok')
    expect((await spot()).waiter).toBeNull()
  })
  it('confirmar o pedido também vale; dono e cozinha não viram garçom da mesa', async () => {
    const hash = await sit()
    const place = async () => {
      await server(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${JSON.stringify([{ productId: product, quantity: 1, optionIds: [] }])}::jsonb, '') as r`)
      return (await root`select id from public.orders where establishment_id = ${est} order by number desc limit 1`)[0].id
    }
    await act(owner, { kind: 'step', id: await place(), station: 'kitchen', from: 'pending', forward: true })
    expect((await spot()).waiter).toBeNull()
    await act(bia, { kind: 'step', id: await place(), station: 'kitchen', from: 'pending', forward: true })
    expect((await spot()).waiter?.id).toBe(bia)
  })
  it('desligado toca para todos; ligado só para o garçom da mesa, e para todos depois de 2 minutos', async () => {
    const hash = await sit()
    await own(ana, ana)
    const id = await call(hash)
    expect([await rings(ana, id), await rings(bia, id)]).toEqual([true, true])
    await root`update public.establishments set calls_to_waiter = true where id = ${est}`
    expect([await rings(ana, id), await rings(bia, id), await rings(owner, id)]).toEqual([true, false, false])
    expect(await openCalls(bia, est)).toEqual([])
    // O dono vê na tela, com o nome de quem cuida, sem tocar.
    expect(await openCalls(owner, est)).toMatchObject([{ id, waiter: expect.any(String) }])
    const { rev } = (await staffFeed(bia, est))!
    await root`update public.waiter_calls set created_at = now() - interval '3 minutes' where id = ${id}`
    expect(await rings(bia, id)).toBe(true)
    expect((await staffFeed(bia, est))!.rev).not.toBe(rev)
    expect(await openCalls(bia, est)).toHaveLength(1)
  })
  it('ligado, mesa sem garçom ou com garçom que saiu da equipe toca para todos', async () => {
    await root`update public.establishments set calls_to_waiter = true where id = ${est}`
    const id = await call(await sit())
    expect(await rings(bia, id)).toBe(true)
    await own(ana, ana)
    expect(await rings(bia, id)).toBe(false)
    await root`delete from public.memberships where establishment_id = ${est} and user_id = ${ana}`
    expect(await rings(bia, id)).toBe(true)
  })
  it('o garçom só mexe em si mesmo; dono escolhe; gente de fora não entra', async () => {
    expect(await own(ana, bia)).toBe('forbidden')
    expect(await own(owner, bia)).toBe('ok')
    expect(await own(ana, null)).toBe('forbidden')
    expect(await own(ana, ana)).toBe('ok')
    expect(await own(ana, null)).toBe('ok')
    const stranger = await member(await newEstablishment(), 'owner')
    const cook = await member(est, 'kitchen')
    for (const user of [stranger, cook]) expect(await own(user, user)).toBe('forbidden')
    expect(await own(owner, stranger)).toBe('bad')
    expect(await own(owner, cook)).toBe('bad')
    expect((await floorWaiters(owner, est)).map((w) => w.id).sort()).toEqual([owner, ana, bia].sort())
    for (const user of [ana, stranger, cook]) expect(await floorWaiters(user, est)).toEqual([])
    expect(await openCalls(stranger, est)).toEqual([])
  })
})

describe('eventos', () => {
  const input = (more = {}) => ({ establishmentId: est, title: 'Samba', description: '', when: '', photo: 'keep', ...more })
  const shown = async () => (await storefront((await root`select slug from public.establishments where id = ${est}`)[0].slug))!.about.events
  it('o cliente vê com a foto e a hora da Bahia, e deixa de ver quando esconde', async () => {
    expect(await saveEvent(owner, input({ when: '2099-01-10T16:00', photo: 'new' }), JPEG)).toBe('ok')
    const [event] = await events(owner, est)
    expect(event).toMatchObject({ when: '2099-01-10T16:00', active: true, over: false })
    expect(new Date(event.startsAt!).toISOString()).toBe('2099-01-10T19:00:00.000Z')
    expect(await shown()).toMatchObject([{ title: 'Samba', image: event.image }])
    expect((await readImage(event.image!))?.equals(JPEG)).toBe(true)
    // Editar sem mexer na foto mantém a foto.
    expect(await saveEvent(owner, input({ id: event.id, title: 'Forró' }), null)).toBe('ok')
    expect(await shown()).toMatchObject([{ title: 'Forró', startsAt: null, image: event.image }])
    expect(await changeEvent(owner, { establishmentId: est, id: event.id, intent: 'toggle' })).toBe('ok')
    expect(await shown()).toEqual([])
    expect(await changeEvent(owner, { establishmentId: est, id: event.id, intent: 'delete' })).toBe('ok')
    expect(await readImage(event.image!)).toBeNull()
  })
  it('o que já passou some sozinho', async () => {
    await saveEvent(owner, input({ when: '2020-01-10T16:00' }), null)
    expect(await shown()).toEqual([])
    expect(await events(owner, est)).toMatchObject([{ over: true }])
  })
  it('só dono e gerente mexem, e campo errado não entra', async () => {
    const manager = await member(est, 'manager'), stranger = await member(await newEstablishment(), 'owner')
    expect(await saveEvent(manager, input(), null)).toBe('ok')
    const [{ id }] = await events(manager, est)
    for (const user of [ana, stranger]) {
      expect(await saveEvent(user, input(), null)).toBe('forbidden')
      expect(await saveEvent(user, input({ id }), null)).toBe('forbidden')
      expect(await changeEvent(user, { establishmentId: est, id, intent: 'delete' })).toBe('forbidden')
      expect(await events(user, est)).toEqual([])
    }
    for (const wrong of [{ title: ' ' }, { when: 'amanhã' }, { when: '2099-13-40T10:00' }, { photo: 'new' }]) expect(await saveEvent(owner, input(wrong), null)).toBe('bad')
    expect(await saveEvent(owner, input({ photo: 'new' }), Buffer.from('<svg/>'))).toBe('bad')
  })
})

describe('página de apresentação', () => {
  const slugOf = async (id: string) => (await root`select slug from public.establishments where id = ${id}`)[0].slug as string
  it('o endereço sai do nome, não repete e não muda com o nome', async () => {
    const name = `Barraca do Zé & Cia ${uniqueName('x')}`
    const [a, b] = [await newEstablishment(name), await newEstablishment(name)]
    const slug = await slugOf(a)
    expect(slug).toMatch(/^barraca-do-ze-cia-x-[0-9a-f]{8}$/)
    expect(await slugOf(b)).toBe(`${slug}-2`)
    await root`update public.establishments set name = 'Outro' where id = ${a}`
    expect(await slugOf(a)).toBe(slug)
    expect(await slugOf(await newEstablishment('🏖️'))).toMatch(/^loja(-\d+)?$/)
  })
  it('mostra só o que é público, e nada de estabelecimento suspenso', async () => {
    await root`insert into public.establishment_profiles (establishment_id, document, pix_key, legal_name, address) values (${est}, '11222333000181', 'segredo@pix.test', 'Sol Ltda', 'Rua 1')`
    const slug = await slugOf(est)
    const shop = (await storefront(slug))!
    expect(shop).toMatchObject({ about: { address: 'Rua 1' }, delivery: false, open: true, hours: [], menu: [{ products: [{ name: 'Água', priceCents: 500 }] }] })
    expect(JSON.stringify(shop)).not.toMatch(/segredo|11222333|Sol Ltda/)
    await root`update public.establishments set status = 'suspended' where id = ${est}`
    expect(await storefront(slug)).toBeNull()
    expect(await storefront("x' or 1=1")).toBeNull()
  })
  it('ninguém troca o endereço direto no banco', async () => {
    expect(await errorCode(asUser(owner, sql`update public.establishments set slug = 'outro' where id = ${est}`))).toBe('42501')
  })
})

describe('sair da mesa', () => {
  it('encerra só este aparelho; a conta e os outros continuam', async () => {
    const [me, friend] = [await sit(), await sit()]
    await server(sql`select private.place_order(${me}, ${randomUUID()}::uuid, ${JSON.stringify([{ productId: product, quantity: 1, optionIds: [] }])}::jsonb, '') as r`)
    expect(await server(sql`select private.leave_table(${me}) as r`)).toBe('ok')
    expect(await server(sql`select private.customer_view(${me}) as r`)).toBeNull()
    expect(await server(sql`select private.session_paid(${me}) as r`)).toBe(false)
    expect(await server(sql`select private.session_receipt(${me}) as r`)).toBeNull()
    expect(await server(sql`select private.customer_tab(${friend}) as r`)).toMatchObject({ total: 500 })
    expect(await server(sql`select private.leave_table('nada') as r`)).toBe('ok')
  })
})
