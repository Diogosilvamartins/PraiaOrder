import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import { askCancel, type CustomerTab } from '@/features/customer/session'
import { act, listTabs } from '@/features/service/staff'
import { orderBoard } from '@/features/orders/list'
import { asUser, errorCode, member, newEstablishment, root } from './helpers'

const call = async <T>(query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r as T

async function place(percent = 10) {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = ${percent}, auto_approve_enabled = false where id = ${id}`
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 1001) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning qr_token`
  const join = async (name: string) => {
    const hash = randomUUID()
    await call(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null}) as r`)
    await call(sql`select private.identify_customer(${hash}, ${name}, '5573999990000') as r`)
    const [s] = await root`select id from public.customer_sessions where token_hash = ${hash}`
    return { hash, id: s.id as string, tab: () => call<CustomerTab>(sql`select private.customer_tab(${hash}) as r`) }
  }
  const order = async (hash: string, quantity = 1) => {
    await call(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${JSON.stringify([{ productId: product.id, quantity, optionIds: [] }])}::jsonb, '') as r`)
    const [o] = await root`select id from public.orders where establishment_id = ${id} order by number desc limit 1`
    return o.id as string
  }
  const [owner, waiter, cashier, kitchen] = await Promise.all((['owner', 'waiter', 'cashier', 'kitchen'] as const).map((r) => member(id, r)))
  const tab = async () => (await listTabs(owner, id))[0]
  const dues = async () => Object.fromEntries((await tab()).people.map((p) => [p.name, p.due]))
  return { id, category: category.id as string, product: product.id as string, join, order, owner, waiter, cashier, kitchen, tab, dues }
}

describe('divisão da conta', () => {
  it('cada um paga o que pediu, e a soma com a taxa fecha no centavo', async () => {
    const p = await place(7)
    const [ana, bia, caio] = [await p.join('Ana'), await p.join('Bia'), await p.join('Caio')]
    for (const [who, n] of [[ana, 1], [bia, 1], [caio, 3]] as const) await p.order(who.hash, n)
    let tab = await p.tab()
    expect(tab.people.map((x) => x.cents).sort()).toEqual([1001, 1001, 3003])
    expect(tab.people.reduce((t, x) => t + x.due, 0)).toBe(tab.total)
    expect(await act(p.cashier, { kind: 'split', id: tab.id, people: [ana.id, bia.id, caio.id] })).toBe('ok')
    tab = await p.tab()
    expect(tab.people.reduce((t, x) => t + x.cents, 0)).toBe(5005)
    expect(tab.people.reduce((t, x) => t + x.due, 0)).toBe(tab.total)
    expect(await act(p.cashier, { kind: 'split', id: tab.id, people: [bia.id] })).toBe('ok')
    expect(await p.dues()).toEqual({ Ana: 0, Bia: tab.total, Caio: 0 })
    expect((await ana.tab()).mine?.due ?? 0).toBe(0)
    expect(await act(p.cashier, { kind: 'split', id: tab.id, people: [] })).toBe('ok')
    expect((await caio.tab()).mine?.subtotal).toBe(3003)
  })

  it('divide um item com valores escolhidos e recusa o que não soma ou é de outra mesa', async () => {
    const p = await place(0)
    const [ana, bia] = [await p.join('Ana'), await p.join('Bia')]
    await p.order(ana.hash)
    const [item] = (await p.tab()).items
    const split = (shares: { id: string; cents: number | null }[], user = p.owner) => act(user, { kind: 'split-item', id: item.id!, shares })
    expect(await split([{ id: ana.id, cents: 300 }, { id: bia.id, cents: null }])).toBe('ok')
    expect(await p.dues()).toEqual({ Ana: 300, Bia: 701 })
    expect((await bia.tab()).items).toEqual([{ name: 'Isca', quantity: 1, cents: 701, whole: 1001 }])
    expect(await split([{ id: ana.id, cents: 300 }, { id: bia.id, cents: 700 }])).toBe('bad')
    expect(await split([{ id: ana.id, cents: 1002 }])).toBe('bad')
    expect(await split([{ id: ana.id, cents: null }, { id: ana.id, cents: null }])).toBe('bad')
    const other = await place(0)
    const stranger = await other.join('Zé')
    expect(await split([{ id: stranger.id, cents: null }])).toBe('bad')
    expect(await split([{ id: ana.id, cents: null }], other.owner)).toBe('forbidden')
    expect(await split([{ id: ana.id, cents: null }], p.kitchen)).toBe('forbidden')
    expect(await p.dues()).toEqual({ Ana: 300, Bia: 701 })
    expect(await errorCode(asUser(p.owner, sql`insert into public.item_shares (item_id, session_id, establishment_id) values (${item.id}, ${bia.id}, ${p.id})`))).toBe('42501')
  })

  it('recebe de uma pessoa com troco, tira só a parte dela e trava a divisão', async () => {
    const p = await place(0)
    const [ana, bia] = [await p.join('Ana'), await p.join('Bia')]
    await p.order(ana.hash)
    await p.order(bia.hash, 2)
    const { id } = await p.tab()
    expect(await call(sql`select private.request_bill(${ana.hash}, ${5000}) as r`)).toBe('ok')
    expect(await call(sql`select private.request_bill(${ana.hash}, ${-1}) as r`)).toBe('bad')
    expect((await p.tab()).people.find((x) => x.name === 'Ana')?.cashFor).toBe(5000)
    expect((await ana.tab()).cashFor).toBe(5000)
    const pay = (over: object) => act(p.cashier, { kind: 'pay', id, method: 'cash', cents: 1001, key: randomUUID(), payer: ana.id, ...over })
    expect(await pay({ received: 1000 })).toBe('bad')
    expect(await pay({ received: 5000, method: 'pix' })).toBe('bad')
    expect(await pay({ payer: randomUUID() })).toBe('bad')
    expect(await pay({ received: 5000 })).toBe('ok')
    const tab = await p.tab()
    expect(tab.payments[0]).toMatchObject({ payer: 'Ana', received: 5000, cents: 1001 })
    expect(tab).toMatchObject({ locked: true })
    expect(await p.dues()).toEqual({ Ana: 0, Bia: 2002 })
    expect(await act(p.owner, { kind: 'split', id, people: [ana.id] })).toBe('locked')
    // Quem chama com quatro parâmetros continua funcionando.
    expect((await asUser(p.cashier, sql`select public.add_payment(${id}, 'card', 2002, ${randomUUID()}) as r`))[0].r).toBe('closed')
  })
})

describe('cancelamento pedido pelo cliente', () => {
  const ask = (hash: string, orderId: string) => askCancel(hash, { orderId, reason: 'mistake' })
  it('antes de confirmar também só solicita, e a gestão aprova; o pedido de outra pessoa não', async () => {
    const p = await place()
    const [ana, bia] = [await p.join('Ana'), await p.join('Bia')]
    const order = await p.order(ana.hash)
    const status = async () => (await root`select status from public.orders where id = ${order}`)[0].status
    expect(await ask(bia.hash, order)).toBe('session')
    expect(await askCancel(ana.hash, { orderId: order, reason: 'x' })).toBe('bad')
    expect(await ask(ana.hash, order)).toBe('ok')
    expect(await ask(ana.hash, order)).toBe('ok')
    expect(await status()).toBe('pending')
    expect(await act(p.owner, { kind: 'decide-cancel', id: order, approve: true, reason: 'Cliente desistiu' })).toBe('ok')
    expect(await status()).toBe('cancelled')
    expect(await ask(ana.hash, order)).toBe('stale')
  })
  it('depois de confirmado espera a equipe: garçom só mantém, a gestão aprova, cozinha nada', async () => {
    const p = await place()
    const ana = await p.join('Ana')
    const [first, second] = [await p.order(ana.hash), await p.order(ana.hash)]
    await root`update public.orders set status = 'preparing' where establishment_id = ${p.id}`
    expect(await ask(ana.hash, first)).toBe('ok')
    expect(await ask(ana.hash, second)).toBe('ok')
    expect((await orderBoard(p.waiter, p.id)).map((o) => o.cancel)).toEqual(['mistake', 'mistake'])
    const decide = (user: string, id: string, approve: boolean) => act(user, { kind: 'decide-cancel', id, approve, reason: 'Cliente desistiu' })
    expect(await decide(p.kitchen, first, true)).toBe('forbidden')
    expect(await decide((await place()).owner, first, true)).toBe('forbidden')
    expect(await decide(p.waiter, first, true)).toBe('forbidden')
    expect(await decide(p.owner, first, true)).toBe('ok')
    expect(await decide(p.waiter, second, false)).toBe('ok')
    expect(await decide(p.owner, second, true)).toBe('stale')
    const rows = await root`select id, status from public.orders where establishment_id = ${p.id}`
    expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({ [first]: 'cancelled', [second]: 'preparing' })
  })
})

it('categoria desligada some do cardápio e não aceita pedido', async () => {
  const p = await place()
  const ana = await p.join('Ana')
  const menu = async () => (await root`select private.sale_menu(${p.id}) as r`)[0].r
  expect(await menu()).toHaveLength(1)
  await asUser(p.owner, sql`update public.categories set active = false where id = ${p.category}`)
  expect(await menu()).toHaveLength(0)
  const result = await call(sql`select private.place_order(${ana.hash}, ${randomUUID()}::uuid, ${JSON.stringify([{ productId: p.product, quantity: 1, optionIds: [] }])}::jsonb, '') as r`).catch(() => 'erro')
  expect(JSON.stringify(result)).not.toContain('"number"')
  expect(await root`select 1 from public.orders where establishment_id = ${p.id}`).toHaveLength(0)
})

it('o banco não compila consultas curtas: a conta da mesa não pode levar meio segundo', async () => {
  expect((await getDb().execute(sql`select current_setting('jit') as r`))[0].r).toBe('off')
})
