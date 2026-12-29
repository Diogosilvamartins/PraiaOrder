import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import { hashToken, newToken } from '@/features/customer/session'
import { deliveryBoard, savePosition } from '@/features/delivery/board'
import { placeDelivery } from '@/features/delivery/delivery'
import type { DeliveryView, PlaceDeliveryResult, Track } from '@/features/delivery/types'
import { orderBoard } from '@/features/orders/list'
import { act, listTabs, staffFeed } from '@/features/service/staff'
import { updateDelivery } from '@/features/settings/update'
import { asUser, errorCode, member, newEstablishment, root } from './helpers'

const HERE = { lat: -14.277, lng: -38.996 }
const one = async <T>(query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r as T

async function place({ fee = 500, radius = null as number | null, account = false } = {}) {
  const id = await newEstablishment()
  const [e] = await root`update public.establishments set delivery_enabled = true, delivery_fee_cents = ${fee}, delivery_radius_m = ${radius},
    lat = ${HERE.lat}, lng = ${HERE.lng} where id = ${id} returning queue_code`
  const code = e.queue_code as string
  const [c] = await root`insert into public.categories (establishment_id, name) values (${id}, 'Pratos') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${c.id}, 'Isca', 4000) returning id`
  const owner = await member(id, 'owner')
  if (account) {
    await root`insert into public.payment_accounts (establishment_id, mp_user_id, access_token, refresh_token, expires_at, connected_by)
      values (${id}, 'x', 'x', 'x', now() + interval '1 day', ${owner})`
  }
  const order = (token: string, over: Record<string, unknown> = {}) => placeDelivery(code, {
    key: randomUUID(), name: 'Ana', whatsapp: `739${Math.floor(10_000_000 + Math.random() * 89_999_999)}`, address: 'Rua do Porto, 12', reference: 'Portão verde', point: HERE,
    pay: 'cash', changeFor: null, note: '', items: [{ productId: product.id, quantity: 1, optionIds: [] }], ...over,
  }, token)
  const placed = async (over: Record<string, unknown> = {}) => {
    const token = newToken()
    const result = await order(token, over)
    if ('error' in result) throw new Error(result.error)
    return { ...result, token, track: (t = token) => one<Track | null>(sql`select private.delivery_track(${code}, ${hashToken(t)}, ${result.id}) as r`) }
  }
  /** Do pedido até o balcão, com a cozinha. */
  const cook = async (orderId: string) => {
    expect(await act(owner, { kind: 'step', id: orderId, station: 'kitchen', from: 'pending', forward: true })).toBe('ok')
    expect(await act(owner, { kind: 'step', id: orderId, station: 'kitchen', from: 'preparing', forward: true })).toBe('ok')
  }
  const view = (token: string | null = null) => one<DeliveryView | null>(sql`select private.delivery_menu(${code}, ${token && hashToken(token)}) as r`)
  return { id, code, owner, product: product.id as string, order, placed, cook, view }
}
const error = (r: PlaceDeliveryResult) => ('error' in r ? r.error : 'ok')

describe('pedido de delivery', () => {
  it('soma a taxa do banco, abre conta própria sem taxa de serviço e aparece no quadro', async () => {
    const p = await place()
    await root`update public.establishments set service_percent = 10 where id = ${p.id}`
    const o = await p.placed({ changeFor: 10_000 })
    expect(await o.track()).toMatchObject({ number: 1, status: 'pending', delivery: 'waiting', feeCents: 500, totalCents: 4500, due: 4500, changeFor: 10_000, customer: 'Ana', to: HERE, courier: null })
    const [shown] = await orderBoard(p.owner, p.id)
    expect(shown).toMatchObject({ spot: 'Delivery', totalCents: 4500, delivery: { status: 'waiting', pay: 'cash', paid: false, feeCents: 500, address: 'Rua do Porto, 12. Portão verde' } })
    const [tab] = await listTabs(p.owner, p.id)
    expect(tab).toMatchObject({ total: 4500, service: 0 })
    expect(tab.items.reduce((t, i) => t + i.cents, 0)).toBe(4500)
  })
  it('a mesma chave não duplica, e devolve a sessão a quem perdeu a resposta', async () => {
    const p = await place()
    const key = randomUUID(), first = newToken(), second = newToken()
    const a = await p.order(first, { key }), b = await p.order(second, { key })
    expect(b).toEqual(a)
    expect((await p.view(second))!.orders).toHaveLength(1)
    expect((await p.view(first))!.orders).toHaveLength(0)
    const [n] = await root`select count(*)::int as n from public.orders where establishment_id = ${p.id}`
    expect(n.n).toBe(1)
  })
  it('recusa desligado, fechado, longe, sem conta de pagamento, troco curto e entrada ruim', async () => {
    const p = await place({ radius: 1000 })
    const t = newToken()
    expect(error(await p.order(t, { point: { ...HERE, lat: HERE.lat + 0.02 } }))).toBe('far')
    expect(error(await p.order(t, { pay: 'online' }))).toBe('online_off')
    expect(error(await p.order(t, { changeFor: 4499 }))).toBe('change')
    expect(error(await p.order(t, { point: null, address: '' }))).toBe('invalid')
    expect(error(await p.order(t, { items: [{ productId: randomUUID(), quantity: 1, optionIds: [] }] }))).toBe('unavailable_item')
    expect(error(await p.order(t, { point: null }))).toBe('ok')
    await root`update public.establishments set accepting_orders = false where id = ${p.id}`
    expect(error(await p.order(t))).toBe('closed')
    await root`update public.establishments set delivery_enabled = false where id = ${p.id}`
    expect(error(await p.order(t))).toBe('off')
    // O link continua mostrando o cardápio, só para consulta.
    expect((await p.view())!).toMatchObject({ enabled: false, menu: [{ products: [{}] }] })
    const [n] = await root`select count(*)::int as n from public.orders where establishment_id = ${p.id}`
    expect(n.n).toBe(1)
  })
  it('segura excesso: 3 pedidos em 10 minutos por aparelho ou por WhatsApp', async () => {
    const p = await place()
    const token = newToken()
    for (let i = 0; i < 3; i++) expect(error(await p.order(token))).toBe('ok')
    expect(error(await p.order(token))).toBe('too_many')
    for (let i = 0; i < 3; i++) expect(error(await p.order(newToken(), { whatsapp: '73988887777' }))).toBe('ok')
    expect(error(await p.order(newToken(), { whatsapp: '73988887777' }))).toBe('too_many')
  })
  it('só o aparelho que pediu acompanha; nem outro cliente, nem outro estabelecimento', async () => {
    const p = await place(), other = await place()
    const o = await p.placed(), stranger = await p.placed()
    expect(await o.track(stranger.token)).toBeNull()
    expect(await o.track(newToken())).toBeNull()
    expect(await one(sql`select private.delivery_track(${other.code}, ${hashToken(o.token)}, ${o.id}) as r`)).toBeNull()
    // A sessão do delivery não abre a tela da mesa.
    expect(await one(sql`select private.customer_view(${hashToken(o.token)}) as r`)).toBeNull()
  })
  it('para pagar pelo celular só anda sozinho depois de pago, e cobra o valor com a taxa', async () => {
    const p = await place({ account: true })
    const o = await p.placed({ pay: 'online' })
    await root`update public.orders set waiting_since = now() - interval '2 hours' where id = ${o.id}`
    expect(await o.track()).toMatchObject({ status: 'pending', due: 4500 })
    const charge = (hash: string, target: string) => one<{ id?: string; cents?: number; error?: string }>(sql`select private.start_charge(${hash}, 1, 'pix', ${target}) as r`)
    const stranger = await p.placed({ pay: 'online' })
    expect(await charge(hashToken(stranger.token), o.id)).toEqual({ error: 'session' })
    const c = await charge(hashToken(o.token), o.id)
    expect(c.cents).toBe(4500)
    await getDb().execute(sql`select private.charge_created(${c.id}, ${randomUUID()}, 'codigo', null)`)
    expect((await o.track())!.pixExpiresAt).toBeGreaterThan(Date.now())
    expect((await o.track())!.charge).toMatchObject({ kind: 'pix', cents: 4500 })
    expect((await stranger.track())!.charge).toBeNull()
    await getDb().execute(sql`select private.charge_paid(${c.id})`)
    expect(await o.track()).toMatchObject({ status: 'preparing', due: 0, paid: 4500 })
    expect(await charge(hashToken(o.token), o.id)).toEqual({ error: 'paid' })
  })
})

describe('entrega', () => {
  const deliver = (user: string, id: string, step: string, more = {}) => act(user, { kind: 'deliver', id, step, ...more })

  it('sai, manda a posição, entrega, registra o dinheiro e apaga as posições', async () => {
    const p = await place()
    const courier = await member(p.id, 'courier')
    const o = await p.placed({ changeFor: 5000 })
    expect(await deliver(courier, o.id, 'take')).toBe('stale')
    await p.cook(o.id)
    // O quadro não entrega delivery: quem faz isso é a tela Entregas.
    expect(await act(p.owner, { kind: 'step', id: o.id, station: 'kitchen', from: 'ready', forward: true })).toBe('delivery')
    expect(await savePosition(courier, p.id, { ...HERE, accuracy: 10 })).toBe('idle')
    expect(await deliver(courier, o.id, 'take')).toBe('ok')
    expect(await act(p.owner, { kind: 'step', id: o.id, station: 'kitchen', from: 'ready', forward: false })).toBe('delivery')
    expect(await savePosition(courier, p.id, { ...HERE, accuracy: 10.4 })).toBe('ok')
    expect(await o.track()).toMatchObject({ delivery: 'out', courier: { ...HERE, seconds: 0 } })
    expect(JSON.stringify(await o.track())).not.toContain('u.')
    expect(await deliver(courier, o.id, 'done')).toBe('unpaid')
    expect(await deliver(courier, o.id, 'done', { method: 'cash' })).toBe('ok')
    expect(await deliver(courier, o.id, 'done', { method: 'cash' })).toBe('stale')
    expect(await o.track()).toMatchObject({ status: 'delivered', delivery: 'done', due: 0, paid: 4500, courier: null, to: null })
    const [d] = await root`select lat, courier_lat, courier_seen_at from public.deliveries where order_id = ${o.id}`
    expect(d).toEqual({ lat: null, courier_lat: null, courier_seen_at: null })
    const [t] = await root`select t.status, count(p.*)::int as n from public.tabs t join public.orders o on o.tab_id = t.id left join public.payments p on p.tab_id = t.id where o.id = ${o.id} group by t.status`
    expect(t).toEqual({ status: 'closed', n: 1 })
    expect(await savePosition(courier, p.id, { ...HERE, accuracy: 10 })).toBe('idle')
  })
  it('o entregador só vê o que pode levar e o que é dele, sem o quadro, as contas e os telefones dos outros', async () => {
    const p = await place()
    const [a, b] = [await member(p.id, 'courier'), await member(p.id, 'courier')]
    const mine = await p.placed(), hidden = await p.placed()
    await p.cook(mine.id)
    const before = await deliveryBoard(b, p.id)
    expect(before!.deliveries.map((d) => [d.id, d.whatsapp])).toEqual([[mine.id, null]])
    expect(before!.couriers).toEqual([])
    expect(before!.preparing).toBe(0)
    await deliver(a, mine.id, 'take')
    expect((await deliveryBoard(a, p.id))!.deliveries[0].whatsapp).toMatch(/^55739/)
    expect((await deliveryBoard(b, p.id))!.deliveries).toEqual([])
    expect(await deliver(b, mine.id, 'done', { method: 'cash' })).toBe('forbidden')
    expect(await deliver(b, mine.id, 'back')).toBe('forbidden')
    expect(await deliver(b, mine.id, 'take', { courier: a })).toBe('forbidden')
    expect(await orderBoard(b, p.id)).toEqual([])
    expect(await listTabs(b, p.id)).toEqual([])
    expect(await asUser(b, sql`select id from public.orders where establishment_id = ${p.id}`)).toEqual([])
    expect(await asUser(b, sql`select id from public.order_items where establishment_id = ${p.id}`)).toEqual([])
    expect(await act(b, { kind: 'step', id: hidden.id, station: 'kitchen', from: 'pending', forward: true })).toBe('forbidden')
    expect(await act(b, { kind: 'reject', id: hidden.id })).toBe('forbidden')
  })
  it('a equipe escolhe o entregador; "não consegui" devolve e apaga a posição', async () => {
    const p = await place()
    const courier = await member(p.id, 'courier'), waiter = await member(p.id, 'waiter')
    const o = await p.placed()
    await p.cook(o.id)
    expect((await staffFeed(courier, p.id))!.alerts).toEqual([`levar:${o.id}`])
    expect(await deliver(waiter, o.id, 'take', { courier: await member((await place()).id, 'courier') })).toBe('forbidden')
    expect(await deliver(waiter, o.id, 'take', { courier })).toBe('ok')
    expect((await staffFeed(courier, p.id))!.alerts).toEqual([`entrega:${o.id}:out`])
    await savePosition(courier, p.id, { ...HERE, accuracy: 5 })
    expect(await deliver(courier, o.id, 'back')).toBe('ok')
    const [d] = await root`select status, courier_id, courier_lat, lat is not null as home from public.deliveries where order_id = ${o.id}`
    expect(d).toEqual({ status: 'waiting', courier_id: null, courier_lat: null, home: true })
  })
  it('cozinha, bar, outro estabelecimento e consulta direta ficam de fora', async () => {
    const p = await place()
    const o = await p.placed()
    await p.cook(o.id)
    const outsider = (await place()).owner
    for (const user of [await member(p.id, 'kitchen'), await member(p.id, 'bar'), outsider]) {
      expect(await deliveryBoard(user, p.id)).toBeNull()
      expect(await deliver(user, o.id, 'take')).toBe('forbidden')
    }
    expect(await savePosition(outsider, p.id, { ...HERE, accuracy: 5 })).toBe('forbidden')
    expect(await savePosition(p.owner, p.id, { lat: 91, lng: 0, accuracy: 5 })).toBe('bad')
    expect(await errorCode(asUser(p.owner, sql`select * from public.deliveries`))).toBe('42501')
    expect(await errorCode(asUser(p.owner, sql`select private.delivery_track(${p.code}, 'x', ${o.id})`))).toBe('42501')
    expect(await errorCode(getDb().execute(sql`select * from public.deliveries`))).toBe('42501')
  })
  it('cancelado encerra a entrega e a conta, e o pago continua registrado', async () => {
    const p = await place({ account: true })
    const o = await p.placed({ pay: 'online' })
    const c = await one<{ id: string }>(sql`select private.start_charge(${hashToken(o.token)}, 1, 'pix', ${o.id}) as r`)
    await getDb().execute(sql`select private.charge_created(${c.id}, ${randomUUID()}, 'codigo', null)`)
    await getDb().execute(sql`select private.charge_paid(${c.id})`)
    await p.cook(o.id)
    expect(await act(p.owner, { kind: 'cancel', id: o.id, reason: 'Lançado por engano' })).toBe('ok')
    expect(await o.track()).toMatchObject({ status: 'cancelled', delivery: 'cancelled', paid: 4500, to: null })
    const unpaid = await p.placed()
    expect(await act(p.owner, { kind: 'reject', id: unpaid.id, reason: 'Lançado por engano' })).toBe('ok')
    const tabs = await root`select status from public.tabs where establishment_id = ${p.id}`
    expect(tabs.map((t) => t.status)).toEqual(['closed', 'closed'])
  })
})

describe('ajustes do delivery', () => {
  it('o garçom não muda; distância exige o ponto', async () => {
    const p = await place()
    const input = { establishmentId: p.id, enabled: true, fee: '7,50', point: '-14.2,-39.1', radius: '2.5' }
    expect(await updateDelivery(await member(p.id, 'waiter'), input)).toBe('forbidden')
    expect(await updateDelivery((await place()).owner, input)).toBe('forbidden')
    expect(await updateDelivery(p.owner, { ...input, point: '' })).toBe('bad')
    expect(await updateDelivery(p.owner, { ...input, point: '100,0' })).toBe('bad')
    expect(await updateDelivery(p.owner, { ...input, fee: 'x' })).toBe('bad')
    expect(await updateDelivery(p.owner, input)).toBe('ok')
    expect(await p.view()).toMatchObject({ enabled: true, feeCents: 750, radius: 2500, point: { lat: -14.2, lng: -39.1 } })
  })
})
