import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { today } from '@/features/day'
import { pdvAct } from '@/features/pdv/pdv'
import { salesReport } from '@/features/reports/report'
import { act } from '@/features/service/staff'
import { changeStock, lowStock, stock } from '@/features/stock/manage'
import { asUser, errorCode, member, newEstablishment, root } from './helpers'

async function place() {
  const id = await newEstablishment()
  const [owner, manager, waiter, cook, cashier] = await Promise.all((['owner', 'manager', 'waiter', 'kitchen', 'cashier'] as const).map((r) => member(id, r)))
  const [c] = await root`insert into public.categories (establishment_id, name) values (${id}, 'Pratos') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${c.id}, 'Isca', 4000) returning id`
  const change = (input: Record<string, string>, user = owner) => changeStock(user, { establishmentId: id, key: randomUUID(), ...input })
  const item = async (name = 'Peixe') => (await stock(owner, id)).items.find((i) => i.name === name)!
  await change({ intent: 'add', name: 'Peixe', unit: 'kg', cost: '40', stock: '10', min: '9,2' })
  await change({ intent: 'add', name: 'Sal', unit: 'g', cost: '0,01' })
  const [fish, salt] = [await item(), await item('Sal')]
  await root`insert into public.product_costs (establishment_id, product_id, ingredient_id, quantity) values (${id}, ${product.id}, ${fish.id}, 0.3), (${id}, ${product.id}, ${salt.id}, 5)`
  await root`insert into public.product_costs (establishment_id, product_id, name, amount_cents) values (${id}, ${product.id}, 'Embalagem', 150)`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning id`
  /** Pedido na mesa, lançado pela equipe: já entra em preparo. */
  const sale = async (quantity: number, over: Record<string, unknown> = {}) => {
    const key = randomUUID()
    const body = { kind: 'sale', key, note: '', spotId: spot.id, place: '', method: null, cents: 4000 * quantity, handed: false, items: [{ productId: product.id, quantity, optionIds: [] }], ...over }
    const result = await pdvAct(owner, id, body)
    if ('error' in result) throw new Error(result.error)
    const [o] = await root`select id, number from public.orders where establishment_id = ${id} and idempotency_key = ${key}`
    return { id: o.id as string, number: o.number as number, again: () => pdvAct(owner, id, body) }
  }
  return { id, owner, manager, waiter, cook, cashier, product: product.id as string, spot: spot.id as string, change, item, fish, salt, sale }
}

describe('estoque', () => {
  it('entrada soma e refaz o custo; perda tira; contagem acerta; repetir não lança de novo', async () => {
    const p = await place()
    expect(p.fish).toMatchObject({ stock: 10, min: 9.2, used: false, moves: [{ kind: 'count', quantity: 10 }] })
    expect(p.salt).toMatchObject({ stock: null, moves: [] })
    const buy = { intent: 'purchase', id: p.fish.id, amount: '5', paid: '210,00', expires: '2027-01-10', key: randomUUID() }
    expect([await p.change(buy, p.manager), await p.change(buy, p.manager)]).toEqual(['ok', 'ok'])
    expect(await p.item()).toMatchObject({ stock: 15, cost_cents: 4200, expires: '2027-01-10' })
    expect(await p.change({ intent: 'loss', id: p.fish.id, amount: '1,5' })).toBe('ok')
    expect(await p.change({ intent: 'count', id: p.fish.id, amount: '9' })).toBe('ok')
    const now = await p.item()
    expect(now.stock).toBe(9)
    expect(now.moves.map((m) => [m.kind, m.quantity])).toEqual([['count', -4.5], ['loss', -1.5], ['purchase', 5], ['count', 10]])
    expect((await lowStock(p.owner, p.id)).map((i) => i.name)).toEqual(['Peixe'])
    // Sem controle não há de onde tirar.
    expect(await p.change({ intent: 'loss', id: p.salt.id, amount: '1' })).toBe('bad')
    for (const amount of ['0', '-1', 'x', '1,2345']) expect(await p.change({ intent: 'purchase', id: p.fish.id, amount })).toBe('bad')
  })

  it('a baixa sai uma vez quando entra em preparo e volta se voltar ou for cancelado', async () => {
    const p = await place()
    const o = await p.sale(2)
    expect((await p.item()).stock).toBe(9.4)
    expect((await p.item('Sal')).stock).toBeNull()
    await o.again()
    const step = (from: string, forward: boolean) => act(p.owner, { kind: 'step', id: o.id, station: 'kitchen', from, forward })
    expect([await step('preparing', true), await step('ready', false)]).toEqual(['ok', 'ok'])
    expect((await p.item()).stock).toBe(9.4)
    expect(await step('preparing', false)).toBe('ok')
    expect((await p.item()).stock).toBe(10)
    expect(await step('pending', true)).toBe('ok')
    expect((await p.item()).stock).toBe(9.4)
    // A receita mudou no meio: volta o que saiu, não o que sairia agora.
    await root`update public.product_costs set quantity = 1 where ingredient_id = ${p.fish.id}`
    expect(await act(p.owner, { kind: 'cancel', id: o.id, reason: 'Lançado por engano' })).toBe('ok')
    const fish = await p.item()
    expect(fish.stock).toBe(10)
    expect(fish.moves[0]).toMatchObject({ kind: 'return', quantity: 0.6, order: o.number, by: null })
    const [{ total }] = await root`select sum(quantity)::float8 as total from public.stock_moves where ingredient_id = ${p.fish.id}`
    expect(total).toBe(10)
  })

  it('bebida que já vem pronta pula o preparo, dá baixa do mesmo jeito e não segura o pedido', async () => {
    const p = await place()
    const [c] = await root`select category_id as id from public.products where id = ${p.product}`
    const [can] = await root`insert into public.products (establishment_id, category_id, name, price_cents, station, needs_prep) values (${p.id}, ${c.id}, 'Lata', 600, 'bar', false) returning id`
    await root`insert into public.product_costs (establishment_id, product_id, ingredient_id, quantity) values (${p.id}, ${can.id}, ${p.fish.id}, 1)`
    const only = await p.sale(1, { cents: 600, items: [{ productId: can.id, quantity: 1, optionIds: [] }] })
    const order = async (id: string) => (await root`select status from public.orders where id = ${id}`)[0].status
    expect(await order(only.id)).toBe('ready')
    expect((await p.item()).stock).toBe(9)

    const mixed = await p.sale(1, { cents: 4600, items: [{ productId: p.product, quantity: 1, optionIds: [] }, { productId: can.id, quantity: 1, optionIds: [] }] })
    expect(await order(mixed.id)).toBe('preparing')
    expect((await root`select progress from public.order_items where order_id = ${mixed.id} order by product_name`).map((i) => i.progress)).toEqual(['preparing', 'ready'])
    const step = (from: string, forward: boolean) => act(p.owner, { kind: 'step', id: mixed.id, station: 'kitchen', from, forward })
    expect(await step('preparing', false)).toBe('ok')
    expect(await order(mixed.id)).toBe('pending')
    expect(await step('pending', true)).toBe('ok')
    expect(await step('preparing', true)).toBe('ok')
    expect(await order(mixed.id)).toBe('ready')
  })

  it('contagem errada não trava a venda: o saldo fica negativo e avisa', async () => {
    const p = await place()
    await p.change({ intent: 'count', id: p.fish.id, amount: '0,1' })
    await p.sale(1)
    expect((await p.item()).stock).toBe(-0.2)
    expect((await lowStock(p.owner, p.id)).map((i) => i.name)).toEqual(['Peixe'])
  })

  it('a aprovação automática também dá baixa, e a recusa não mexe em nada', async () => {
    const p = await place()
    const [a, b] = [await p.sale(1), await p.sale(1)]
    for (const o of [a, b]) await act(p.owner, { kind: 'step', id: o.id, station: 'kitchen', from: 'preparing', forward: false })
    expect((await p.item()).stock).toBe(10)
    expect(await act(p.owner, { kind: 'reject', id: b.id, reason: 'Lançado por engano' })).toBe('ok')
    await root`update public.orders set waiting_since = now() - interval '1 hour' where id = ${a.id}`
    await asUser(p.waiter, sql`select public.staff_feed(${p.id})`)
    expect((await p.item()).stock).toBe(9.7)
  })

  it('vendas ao mesmo tempo não perdem baixa', async () => {
    const p = await place()
    await Promise.all(Array.from({ length: 8 }, () => p.sale(1, { spotId: null, place: 'Balcão', method: 'cash', cents: 4000, handed: true }).catch((e: Error) => { expect(e.message).toBe('cash_closed') })))
    expect(await pdvAct(p.owner, p.id, { kind: 'open', cents: 0 })).toEqual({ result: 'ok' })
    await Promise.all(Array.from({ length: 8 }, () => p.sale(1, { spotId: null, place: 'Balcão', method: 'cash', cents: 4000, handed: true })))
    expect((await p.item()).stock).toBe(7.6)
  })

  it('só dono e gerente veem e mexem, e ninguém escreve o saldo direto', async () => {
    const p = await place(), other = await place()
    for (const user of [p.waiter, p.cook, p.cashier, other.owner]) {
      expect((await stock(user, p.id)).items).toEqual([])
      expect(await lowStock(user, p.id)).toEqual([])
      expect(await p.change({ intent: 'count', id: p.fish.id, amount: '1' }, user)).toBe('forbidden')
      expect(await p.change({ intent: 'add', name: 'x', unit: 'kg', cost: '1' }, user)).toBe('forbidden')
      expect(await p.change({ intent: 'update', id: p.fish.id, name: 'x', unit: 'kg', cost: '1' }, user)).toBe('forbidden')
      expect(await asUser(user, sql`select 1 from public.stock_moves where establishment_id = ${p.id}`)).toEqual([])
      expect(await salesReport(user, p.id, today(), today())).toBeNull()
    }
    expect(await errorCode(asUser(p.owner, sql`update public.ingredients set stock = 99 where id = ${p.fish.id}`))).toBe('42501')
    expect(await errorCode(asUser(p.owner, sql`insert into public.ingredients (establishment_id, name, unit, cost_cents, stock) values (${p.id}, 'y', 'kg', 1, 9)`))).toBe('42501')
    expect(await errorCode(asUser(p.owner, sql`insert into public.stock_moves (establishment_id, ingredient_id, kind, quantity) values (${p.id}, ${p.fish.id}, 'count', 1)`))).toBe('42501')
    expect(await errorCode(asUser(p.owner, sql`select 1 from public.order_item_costs`))).toBe('42501')
    expect((await p.item()).stock).toBe(10)
  })
})

describe('relatórios', () => {
  it('soma receita, custo do dia da venda e forma de pagamento; cancelado não entra', async () => {
    const p = await place()
    const day = today()
    await p.sale(2)
    // Custo de uma isca: 0,3 x 40 + 5 x 0,01 + 1,50 = R$ 13,55. O preço do peixe muda depois.
    await p.change({ intent: 'purchase', id: p.fish.id, amount: '1', paid: '100' })
    const gone = await p.sale(1)
    expect(await act(p.owner, { kind: 'cancel', id: gone.id, reason: 'Lançado por engano' })).toBe('ok')
    await pdvAct(p.owner, p.id, { kind: 'open', cents: 0 })
    await p.sale(1, { spotId: null, place: 'Balcão', method: 'credit', handed: true })
    const r = (await salesReport(p.manager, p.id, day, day))!
    const cost = 2 * 1355 + 3155
    expect(r).toMatchObject({
      orders: 2, days: [{ day, orders: 2, revenue: 12_000, cost }], categories: [{ name: 'Pratos', revenue: 12_000, cost }],
      products: [{ id: p.product, name: 'Isca', quantity: 3, revenue: 12_000, cost, complete: true, target: null }], payments: [{ method: 'credit', cents: 4000 }],
    })
    expect(await salesReport(p.owner, p.id, '2020-01-01', '2020-01-02')).toMatchObject({ orders: 0, days: [], products: [], payments: [], waiters: [] })
    expect(await salesReport(p.owner, p.id, '2020-01-02', '2020-01-01')).toBeNull()
    expect(await salesReport(p.owner, p.id, '2020-01-01', '2026-01-01')).toBeNull()
    // Produto apagado continua no relatório, com o custo daquele dia.
    await root`delete from public.products where id = ${p.product}`
    expect((await salesReport(p.owner, p.id, day, day))!.products).toMatchObject([{ id: null, name: 'Isca', quantity: 3, cost, complete: true }])
  })

  it('a taxa da comanda é dividida entre os garçons sem perder centavo, e só conta como recebida depois de paga', async () => {
    const p = await place()
    await root`update public.establishments set service_percent = 10 where id = ${p.id}`
    await root`update public.products set price_cents = 1005 where id = ${p.product}`
    const second = await member(p.id, 'waiter')
    const orders = [await p.sale(1, { cents: 1106 }), await p.sale(1, { cents: 1106 }), await p.sale(1, { cents: 1106 })]
    await root`update public.orders set approved_by = ${p.waiter} where id in (${orders[0].id}, ${orders[1].id})`
    // Confirmado pela cozinha: conta para quem entregou.
    await root`update public.orders set approved_by = ${p.cook} where id = ${orders[2].id}`
    await root`update public.order_items set delivered_by = ${second}, delivered_at = now() where order_id = ${orders[2].id}`
    const waiters = async () => (await salesReport(p.owner, p.id, today(), today()))!.waiters
    const before = await waiters()
    expect(before.map((w) => [w.orders, w.received])).toEqual([[2, 0], [1, 0]])
    // 10% de R$ 30,15 são R$ 3,02.
    expect(before.reduce((t, w) => t + w.expected, 0)).toBe(302)
    const [tab] = await root`select id from public.tabs where spot_id = ${p.spot} and status = 'open'`
    expect(await act(p.owner, { kind: 'pay', id: tab.id, method: 'cash', cents: 3317, key: randomUUID() })).toMatch(/ok|closed/)
    if ((await root`select status from public.tabs where id = ${tab.id}`)[0].status === 'open') await act(p.owner, { kind: 'close', id: tab.id })
    expect((await waiters()).reduce((t, w) => t + w.received, 0)).toBe(302)
  })

  it('a comissão é sobre o que o garçom atendeu e já foi pago, e cada um só vê a própria', async () => {
    const p = await place()
    const other = await member(p.id, 'waiter')
    const o = await p.sale(2)
    await root`update public.orders set approved_by = ${p.waiter} where id = ${o.id}`
    const mine = async (user: string) => (await asUser(user, sql`select public.my_commission(${p.id}, ${today()}::date, ${today()}::date) as r`))[0].r
    const rate = (user: string, percent: number) => asUser(user, sql`update public.establishments set commission_percent = ${percent} where id = ${p.id}`)
    expect(await errorCode(rate(p.manager, 50))).toBe('42501')
    await rate(p.owner, 2.5)
    expect(await mine(p.waiter)).toMatchObject({ percent: 2.5, orders: 1, cents: 8000, commission: 0, pending: 200 })
    const [tab] = await root`select id from public.tabs where spot_id = ${p.spot} and status = 'open'`
    await act(p.owner, { kind: 'pay', id: tab.id, method: 'cash', cents: 8000, key: randomUUID() })
    expect(await mine(p.waiter)).toMatchObject({ commission: 200, pending: 0 })
    expect(await mine(other)).toMatchObject({ orders: 0, commission: 0 })
    for (const user of [p.owner, p.manager, p.cashier, p.cook]) expect(await mine(user)).toBeNull()
    expect((await salesReport(p.owner, p.id, today(), today()))!.waiters.map((w) => w.commission)).toEqual([200])
  })
})
