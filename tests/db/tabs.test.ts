import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, root } from './helpers'

const call = async (query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r
const staff = async (user: string, query: ReturnType<typeof sql>) => (await asUser(user, query))[0].r

type Tab = { id: string; status: string; subtotal: number; service: number; total: number; paid: number; billRequested: boolean; items: unknown[]; payments: { id: string }[] }

async function makeTab(percent = 10) {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = ${percent} where id = ${id}`
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning qr_token`
  const join = async () => {
    const hash = randomUUID()
    await call(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null}) as r`)
    await identifyCustomer(hash)
    return hash
  }
  const order = (hash: string, quantity = 1) => call(sql`select private.place_order(${hash}, ${randomUUID()}::uuid,
    ${JSON.stringify([{ productId: product.id, quantity, optionIds: [] }])}::jsonb, '') as r`)
  const [owner, waiter, cashier, kitchen] = await Promise.all((['owner', 'waiter', 'cashier', 'kitchen'] as const).map((r) => member(id, r)))
  const tabs = async (user = owner) => (await staff(user, sql`select public.list_tabs(${id}) as r`)) as Tab[]
  return { id, join, order, owner, waiter, cashier, kitchen, tabs }
}

const pay = (user: string, tab: string, cents: number, key: string = randomUUID(), method = 'card') =>
  staff(user, sql`select public.add_payment(${tab}, ${method}, ${cents}, ${key}) as r`)

describe('comanda', () => {
  it('cobra a taxa que o dono definiu e recusa fora de 0 a 100', async () => {
    const p = await makeTab(35)
    await p.order(await p.join())
    const [tab] = await p.tabs()
    expect([tab.subtotal, tab.service, tab.total]).toEqual([4000, 1400, 5400])
    const set = (percent: number) => asUser(p.owner, sql`update public.establishments set service_percent = ${percent} where id = ${p.id}`)
    await set(100)
    expect(await errorCode(set(101))).toBe('23514')
    expect(await errorCode(set(-1))).toBe('23514')
  })

  it('junta os pedidos do local, soma a taxa e ignora o que foi cancelado', async () => {
    const p = await makeTab()
    const [a, b] = [await p.join(), await p.join()]
    await p.order(a)
    await p.order(b, 2)
    let [tab] = await p.tabs()
    expect([tab.subtotal, tab.service, tab.total, tab.items.length]).toEqual([12000, 1200, 13200, 2])
    await root`update public.orders set status = 'cancelled' where establishment_id = ${p.id} and total_cents = 8000`
    ;[tab] = await p.tabs()
    expect(tab.total).toBe(4400)
    expect(((await call(sql`select private.customer_tab(${b}) as r`)) as Tab).total).toBe(4400)
  })
  it('recebe em partes sem passar do valor, não duplica o toque e fecha quando quita', async () => {
    const p = await makeTab()
    const hash = await p.join()
    await p.order(hash)
    const [tab] = await p.tabs()
    expect(await pay(p.waiter, tab.id, 4401)).toBe('bad')
    expect(await pay(p.waiter, tab.id, 0)).toBe('bad')
    expect(await pay(p.waiter, tab.id, 100, randomUUID(), 'cheque')).toBe('bad')
    const key = randomUUID()
    expect(await pay(p.waiter, tab.id, 2000, key)).toBe('ok')
    expect(await pay(p.waiter, tab.id, 2000, key)).toBe('ok')
    expect((await p.tabs())[0].paid).toBe(2000)
    expect(await staff(p.cashier, sql`select public.close_tab(${tab.id}) as r`)).toBe('bad')
    expect(await pay(p.cashier, tab.id, 2400, randomUUID(), 'cash')).toBe('closed')
    expect((await p.tabs())[0].status).toBe('closed')
    // Fechada: a sessão do cliente acaba e o próximo pedido abre outra comanda.
    expect(await call(sql`select private.customer_tab(${hash}) as r`)).toBeNull()
    expect(await call(sql`select private.customer_view(${hash}) as r`)).toBeNull()
    expect(await pay(p.cashier, tab.id, 100)).toBe('stale')
    await p.order(await p.join())
    expect((await p.tabs()).map((t) => t.status).sort()).toEqual(['closed', 'open'])
    expect(await staff(p.owner, sql`select public.reopen_tab(${tab.id}) as r`)).toBe('stale')
  })
  it('pedido enviado enquanto a comanda fecha entra em uma comanda nova, nunca fica sem conta', async () => {
    const p = await makeTab(0)
    const hash = await p.join()
    await p.order(hash)
    const [tab] = await p.tabs()
    let late: Promise<unknown> = Promise.resolve()
    await root.begin(async (tx) => {
      await tx`update public.tabs set status = 'closed', closed_at = now() where id = ${tab.id}`
      late = p.order(hash)
      await new Promise((r) => setTimeout(r, 500))
    })
    await late
    const orders = await root`select tab_id from public.orders where establishment_id = ${p.id}`
    expect(orders.length).toBe(2)
    expect(new Set(orders.map((o) => o.tab_id)).size).toBe(2)
    expect(orders.every((o) => o.tab_id)).toBe(true)
  })
  it('a taxa pode ser tirada, mas não depois de recebido mais que o novo total', async () => {
    const p = await makeTab()
    await p.order(await p.join())
    const [tab] = await p.tabs()
    const waive = (on: boolean) => staff(p.waiter, sql`select public.set_tab_service(${tab.id}, ${on}) as r`)
    expect(await waive(true)).toBe('ok')
    expect((await p.tabs())[0].total).toBe(4000)
    await waive(false)
    await pay(p.waiter, tab.id, 4200)
    expect(await waive(true)).toBe('bad')
    expect((await p.tabs())[0].total).toBe(4400)
  })
  it('só dono ou gerente desfaz recebimento e reabre; cozinha e outro lugar não veem dinheiro', async () => {
    const p = await makeTab(0)
    const other = await makeTab(0)
    await p.order(await p.join())
    const [tab] = await p.tabs()
    await pay(p.cashier, tab.id, 1000)
    const [payment] = (await p.tabs())[0].payments
    const voidIt = (user: string) => staff(user, sql`select public.void_payment(${payment.id}, 'Lançado por engano') as r`)
    for (const user of [p.cashier, p.waiter, other.owner]) expect(await voidIt(user)).toBe('forbidden')
    expect(await voidIt(p.owner)).toBe('ok')
    expect((await p.tabs())[0].paid).toBe(0)
    for (const user of [p.kitchen, other.owner]) {
      expect(await pay(user, tab.id, 100)).toBe('forbidden')
      expect(await p.tabs(user)).toEqual([])
      expect(await asUser(user, sql`select * from public.payments where establishment_id = ${p.id}`)).toEqual([])
    }
    await pay(p.cashier, tab.id, 4000)
    expect(await staff(p.cashier, sql`select public.reopen_tab(${tab.id}) as r`)).toBe('forbidden')
    expect(await staff(p.owner, sql`select public.reopen_tab(${tab.id}) as r`)).toBe('ok')
    expect(await errorCode(asUser(p.owner, sql`update public.tabs set status = 'closed' where id = ${tab.id}`))).toBe('42501')
    expect(await errorCode(asUser(p.owner, sql`delete from public.payments where tab_id = ${tab.id}`))).toBe('42501')
    expect(await errorCode(getDb().execute(sql`select public.add_payment(${tab.id}, 'cash', 1, ${randomUUID()})`))).toBe('42501')
  })
  it('o cliente pede a conta e o salão é avisado', async () => {
    const p = await makeTab()
    const hash = await p.join()
    await p.order(hash)
    expect(await call(sql`select private.request_bill(${hash}) as r`)).toBe('ok')
    const feed = (await staff(p.cashier, sql`select public.staff_feed(${p.id}) as r`)) as { alerts: string[] }
    expect(feed.alerts.some((k) => k.startsWith('conta:'))).toBe(true)
    expect(await call(sql`select private.request_bill(${randomUUID()}) as r`)).toBe('session')
  })
})
