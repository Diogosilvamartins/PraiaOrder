import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import type { Entry, FloorSpot } from '@/features/floor/types'
import { act, staffFeed } from '@/features/service/staff'
import { addToWaitlist, floorMap, waitlist } from '@/features/floor/floor'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, root } from './helpers'

const server = async (query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r
let est: string, waiter: string, code: string, product: string
let small: string, big: string, qr: string
beforeEach(async () => {
  est = await newEstablishment()
  waiter = await member(est, 'waiter')
  code = (await root`select queue_code from public.establishments where id = ${est}`)[0].queue_code
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${est}, 'Areia') returning id`
  const spots = await root`insert into public.spots (establishment_id, sector_id, kind, label, seats) values (${est}, ${sector.id}, 'table', '1', 2), (${est}, ${sector.id}, 'table', '2', 6) returning id, qr_token`
  ;[small, big] = spots.map((s) => s.id)
  qr = spots[0].qr_token
  const [category] = await root`insert into public.categories (establishment_id, name) values (${est}, 'x') returning id`
  product = (await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${est}, ${category.id}, 'Água', 500) returning id`)[0].id
})

const spot = async (id: string) => (await floorMap(waiter, est)).flatMap((s) => s.spots).find((s) => s.id === id) as FloorSpot
const hold = (id: string, seen: string, next: string, user = waiter) => act(user, { kind: 'hold', id, seen, next })
const step = (id: string, name: string, spotId?: string, user = waiter) => act(user, { kind: 'queue', id, step: name, spotId })
const guest = async (name: string, party: number, user = waiter) => {
  expect(await addToWaitlist(user, { establishmentId: est, name, whatsapp: '', party: String(party) })).toBe('ok')
  return (await find(name)).id
}
const find = async (name: string) => (await waitlist(waiter, est)).find((e) => e.name === name) as Entry
const sit = async () => {
  const hash = randomUUID()
  await server(sql`select private.open_customer_session(${qr}, ${hash}, ${null}) as r`)
  await identifyCustomer(hash)
  return hash
}

describe('controle visual das mesas', () => {
  it('acompanha o cliente: livre, ocupada, pediu a conta, paga e livre de novo', async () => {
    expect((await spot(small)).status).toBe('free')
    const hash = await sit()
    expect(await spot(small)).toMatchObject({ status: 'occupied', tab: null })
    await server(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${JSON.stringify([{ productId: product, quantity: 2, optionIds: [] }])}::jsonb, '') as r`)
    expect(await spot(small)).toMatchObject({ status: 'occupied', tab: { due: 1000, items: [{ name: 'Água', quantity: 2, progress: 'queued' }] } })
    expect(await hold(small, 'occupied', 'free')).toBe('tab_open')
    await server(sql`select private.request_bill(${hash}) as r`)
    expect((await spot(small)).status).toBe('bill')
    const [tab] = await root`select id from public.tabs where spot_id = ${small}`
    expect(await act(waiter, { kind: 'pay', id: tab.id, method: 'cash', cents: 1000, key: randomUUID() })).toBe('closed')
    expect(await spot(small)).toMatchObject({ status: 'paid', tab: null })
    expect(await hold(small, 'paid', 'free')).toBe('ok')
    expect((await spot(small)).status).toBe('free')
  })
  it('mesa liberada com pendência fica livre, e não "Paga"', async () => {
    const hash = await sit()
    await server(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${JSON.stringify([{ productId: product, quantity: 2, optionIds: [] }])}::jsonb, '') as r`)
    const [tab] = await root`select id from public.tabs where spot_id = ${small}`
    // O valor todo está numa cobrança online sem resultado.
    await root`insert into public.online_charges (establishment_id, tab_id, amount_cents, kind, status, state, state_at)
      select t.establishment_id, t.id, v.total, 'card', 'creating', 'uncertain', now()
      from public.tabs t cross join lateral private.tab_totals(t.id) v where t.id = ${tab.id}`
    const owner = await member(est, 'owner')
    const [row] = await asUser(owner, sql`select public.release_tab(${tab.id}, 'Cliente saiu sem confirmar o cartão', null) as r`)
    expect(row.r).toBe('ok')
    expect(await spot(small)).toMatchObject({ status: 'free', hold: 'free', tab: null })
  })
  it('toque atrasado não desfaz o que outra pessoa fez', async () => {
    expect(await hold(small, 'free', 'reserved')).toBe('ok')
    expect(await hold(small, 'free', 'occupied')).toBe('stale')
    expect((await spot(small)).status).toBe('reserved')
  })
  it('cozinha e gente de fora não veem nem mudam nada', async () => {
    const outsiders = [await member(est, 'kitchen'), await member(await newEstablishment(), 'owner')]
    const entry = await guest('Ana', 2)
    for (const user of outsiders) {
      expect(await floorMap(user, est)).toEqual([])
      expect(await waitlist(user, est)).toEqual([])
      expect(await hold(small, 'free', 'occupied', user)).toBe('forbidden')
      expect(await step(entry, 'call', undefined, user)).toBe('forbidden')
      expect(await addToWaitlist(user, { establishmentId: est, name: 'Intruso', whatsapp: '', party: '2' })).toBe('forbidden')
      expect(await errorCode(asUser(user, sql`select * from public.waitlist_entries`))).toBe('42501')
    }
    expect(JSON.stringify(await floorMap(waiter, est))).not.toContain(qr)
  })
  it('a tela da equipe percebe a mudança', async () => {
    const rev = async () => (await staffFeed(waiter, est))!.rev
    const before = await rev()
    await hold(small, 'free', 'reserved')
    expect(await rev()).not.toBe(before)
  })
})

describe('lista de espera', () => {
  it('chamar guarda a menor mesa que serve; "Chegou" ocupa', async () => {
    const ana = await guest('Ana', 2), bruno = await guest('Bruno', 5)
    expect(await step(bruno, 'call')).toBe('ok')
    expect(await spot(big)).toMatchObject({ status: 'reserved', group: { name: 'Bruno', party: 5 } })
    expect(await step(ana, 'call')).toBe('ok')
    expect((await find('Ana')).spot).toBe('Mesa 1 (Areia)')
    expect(await hold(small, 'reserved', 'free')).toBe('called')
    expect(await step(ana, 'seat')).toBe('ok')
    expect(await spot(small)).toMatchObject({ status: 'occupied', group: null })
    expect(await step(ana, 'seat')).toBe('stale')
  })
  it('mesa liberada chama o primeiro que cabe; quem não veio passa a vez', async () => {
    for (const id of [small, big]) await hold(id, 'free', 'occupied')
    const grupo = await guest('Grupo', 5)
    await guest('Ana', 2)
    await guest('Bia', 2)
    await hold(small, 'occupied', 'free')
    expect(await Promise.all(['Grupo', 'Ana', 'Bia'].map(async (n) => (await find(n)).status))).toEqual(['waiting', 'called', 'waiting'])
    expect(await step((await find('Ana')).id, 'cancel')).toBe('ok')
    expect(await find('Bia')).toMatchObject({ status: 'called', spot: 'Mesa 1 (Areia)' })
    expect(await step(grupo, 'call')).toBe('ok')
    expect(await find('Grupo')).toMatchObject({ status: 'called', spot: null })
  })
  it('mesa escolhida precisa ser daqui e estar livre', async () => {
    const ana = await guest('Ana', 2)
    const other = await newEstablishment()
    const [sector] = await root`insert into public.sectors (establishment_id, name) values (${other}, 'x') returning id`
    const [foreign] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${other}, ${sector.id}, 'table', '9') returning id`
    await hold(small, 'free', 'occupied')
    for (const target of [foreign.id, small]) expect(await step(ana, 'call', target)).toBe('stale')
    expect(await step(ana, 'call', big)).toBe('ok')
  })
  it('dois garçons chamando ao mesmo tempo não dão a mesma mesa', async () => {
    const [ana, bia] = [await guest('Ana', 2), await guest('Bia', 2)]
    expect(await Promise.all([step(ana, 'call'), step(bia, 'call')])).toEqual(['ok', 'ok'])
    const spots = [(await find('Ana')).spot, (await find('Bia')).spot]
    expect(new Set(spots).size).toBe(2)
  })
  it('quem lê o QR da mesa guardada já conta como chegou', async () => {
    const ana = await guest('Ana', 2)
    await step(ana, 'call')
    await sit()
    expect((await find('Ana')).status).toBe('seated')
  })
})

describe('entrar na fila pelo QR', () => {
  const join = (hash: string, key = randomUUID(), queue = code) =>
    server(sql`select private.queue_join(${queue}, ${key}::uuid, ${hash}, 'Caio', '5573999990000', 3) as r`)
  const view = (hash: string | null, queue = code) => server(sql`select private.queue_view(${queue}, ${hash}) as r`) as Promise<{ entry: { ahead: number; status: string } | null } | null>

  it('repetir o envio não entra duas vezes, e só quem tem o cookie vê o lugar', async () => {
    await guest('Ana', 2)
    const [key, hash] = [randomUUID(), randomUUID()]
    expect([await join(randomUUID(), key), await join(hash, key)]).toEqual(['ok', 'ok'])
    expect((await waitlist(waiter, est)).filter((e) => e.name === 'Caio')).toHaveLength(1)
    expect((await view(hash))!.entry).toMatchObject({ ahead: 1, status: 'waiting' })
    expect((await view(randomUUID()))!.entry).toBeNull()
    expect((await view(null))!.entry).toBeNull()
    expect((await staffFeed(waiter, est))!.alerts.some((a) => a.startsWith('espera:'))).toBe(true)
  })
  it('sair devolve a mesa guardada', async () => {
    const hash = randomUUID()
    await join(hash)
    await step((await find('Caio')).id, 'call')
    expect((await spot(big)).status).toBe('reserved')
    await getDb().execute(sql`select private.queue_leave(${code}, ${hash})`)
    expect((await spot(big)).status).toBe('free')
    expect((await view(hash))!.entry!.status).toBe('cancelled')
  })
  it('código errado ou estabelecimento suspenso não abre nada', async () => {
    expect(await join(randomUUID(), randomUUID(), 'f'.repeat(32))).toBe('gone')
    expect(await view(null, 'f'.repeat(32))).toBeNull()
    await root`update public.establishments set status = 'suspended' where id = ${est}`
    expect(await join(randomUUID())).toBe('gone')
    expect(await view(null)).toBeNull()
  })
  it('freia uma enxurrada, mas a equipe continua incluindo à mão', async () => {
    for (let i = 0; i < 30; i++) expect(await join(randomUUID())).toBe('ok')
    expect(await join(randomUUID())).toBe('busy')
    await guest('Ana', 2)
  })
  it('nome e WhatsApp somem depois de um dia', async () => {
    await join(randomUUID())
    await root`update public.waitlist_entries set created_at = now() - interval '25 hours' where establishment_id = ${est}`
    expect(await waitlist(waiter, est)).toEqual([])
    await guest('Ana', 2)
    expect(await root`select name from public.waitlist_entries where establishment_id = ${est}`).toEqual([{ name: 'Ana' }])
  })
})
