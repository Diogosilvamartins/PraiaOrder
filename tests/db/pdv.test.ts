import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import { saveAccount } from '@/features/online-payment/account'
import { startPdvPayment, reconcile } from '@/features/online-payment/charges'
import { checkout } from '@/features/pdv/checkout'
import { fakeMercadoPago } from '../fake-mercado-pago'
import { pdv, pdvAct } from '@/features/pdv/pdv'
import type { CashResult, SaleResult } from '@/features/pdv/types'
import { listTabs } from '@/features/service/staff'
import { asUser, errorCode, member, newEstablishment, protectPayments, root } from './helpers'

async function shop(percent = 10) {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = ${percent} where id = ${id}`
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [coco] = await root`insert into public.products (establishment_id, category_id, name, price_cents, station) values (${id}, ${category.id}, 'Coco', 1000, 'bar') returning id`
  const [meat] = await root`insert into public.products (establishment_id, category_id, name, price_cents, asks_doneness) values (${id}, ${category.id}, 'Picanha', 5005, true) returning id`
  const [cheese] = await root`insert into public.product_options (establishment_id, product_id, name, price_cents) values (${id}, ${meat.id}, 'Queijo', 500) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning id`
  const [owner, cashier, waiter] = await Promise.all((['owner', 'cashier', 'waiter'] as const).map((r) => member(id, r)))
  const act = (body: object, user = cashier) => pdvAct(user, id, body)
  const sale = (over: object = {}, user = cashier) => act({
    kind: 'sale', key: randomUUID(), note: '', spotId: null, place: 'Balcão', method: 'cash', cents: 2000, handed: false,
    items: [{ productId: coco.id, quantity: 2, optionIds: [] }], ...over,
  }, user) as Promise<SaleResult>
  const cash = async (user = cashier) => (await pdv(user, id)).cash
  const open = (cents = 10_000) => act({ kind: 'open', cents }) as Promise<CashResult>
  return { id, coco: coco.id as string, meat: meat.id as string, cheese: cheese.id as string, spot: spot.id as string, owner, cashier, waiter, act, sale, cash, open }
}

describe('PDV', () => {
  it('vende no balcão sem taxa, manda para o preparo e soma no caixa', async () => {
    const s = await shop()
    expect(await s.sale()).toEqual({ error: 'cash_closed' })
    expect(await s.open()).toEqual({ result: 'ok' })
    expect(await s.open()).toEqual({ result: 'stale' })
    expect(await s.sale()).toEqual({ number: 1, cents: 2000, closed: true })
    expect(await s.sale({ method: 'debit' })).toMatchObject({ number: 2, closed: true })
    expect((await s.cash()).open).toMatchObject({ opening: 10_000, cash: 2000, debit: 2000, credit: 0, card: 0, expected: 12_000 })
    const orders = await root`select o.status, i.progress, o.spot_name, o.approved_by from public.orders o join public.order_items i on i.order_id = o.id where o.establishment_id = ${s.id}`
    expect(orders).toHaveLength(2)
    expect(orders[0]).toMatchObject({ status: 'preparing', progress: 'preparing', spot_name: 'Balcão', approved_by: s.cashier })
  })

  it('repetir o mesmo envio não vende duas vezes, nem ao mesmo tempo', async () => {
    const s = await shop()
    await s.open()
    const key = randomUUID()
    const answers = await Promise.all([s.sale({ key }), s.sale({ key }), s.sale({ key })])
    expect(answers).toEqual(Array(3).fill({ number: 1, cents: 2000, closed: true }))
    expect((await s.cash()).open!.cash).toBe(2000)
    // A mesma chave em outro estabelecimento é outra venda.
    const other = await shop()
    await other.open()
    expect(await other.sale({ key })).toMatchObject({ number: 1 })
  })

  it('na mesa cobra a taxa, e pode lançar na comanda com o caixa fechado', async () => {
    const s = await shop()
    expect(await s.sale({ spotId: s.spot, method: null, cents: 2200 })).toMatchObject({ number: 1, closed: false })
    const [tab] = await listTabs(s.cashier, s.id)
    expect(tab).toMatchObject({ spot: 'Mesa 1 (Areia)', status: 'open', total: 2200, paid: 0 })
    await s.open()
    // Paga só a venda nova: a comanda continua com o que já havia.
    expect(await s.sale({ spotId: s.spot, method: 'pix', cents: 2200 })).toMatchObject({ number: 2, closed: false })
    expect((await listTabs(s.cashier, s.id))[0]).toMatchObject({ id: tab.id, total: 4400, paid: 2200 })
    expect((await pdv(s.cashier, s.id)).view.spots).toMatchObject([{ status: 'open', waived: false }])
    // Receber pela comanda também entra no caixa aberto.
    await asUser(s.waiter, sql`select public.add_payment(${tab.id}, 'cash', 2200, ${randomUUID()})`)
    expect((await s.cash()).open).toMatchObject({ pix: 2200, cash: 2200, expected: 12_200 })
  })

  it('confere preço, ponto, adicionais e disponibilidade, sem gravar pela metade', async () => {
    const s = await shop()
    await s.open()
    const meat = (over: object = {}) => ({ items: [{ productId: s.meat, quantity: 1, optionIds: [s.cheese], doneness: 'Ao ponto', ...over }], cents: 5505 })
    expect(await s.sale({ cents: 1 })).toEqual({ error: 'price' })
    expect(await s.sale(meat({ doneness: undefined }))).toEqual({ error: 'doneness' })
    expect(await s.sale(meat({ optionIds: [randomUUID()] }))).toEqual({ error: 'unavailable_item' })
    expect(await s.sale({ spotId: randomUUID() })).toEqual({ error: 'gone' })
    expect(await s.sale({ method: null })).toEqual({ error: 'invalid' })
    expect(await s.sale({ place: ' ' })).toEqual({ error: 'invalid' })
    expect(await s.sale({ items: [] })).toEqual({ error: 'invalid' })
    const other = await shop()
    expect(await s.sale({ items: [{ productId: other.coco, quantity: 2, optionIds: [] }] })).toEqual({ error: 'unavailable_item' })
    expect(await s.sale({ spotId: other.spot, cents: 2200 })).toEqual({ error: 'gone' })
    await root`update public.products set available = false where id = ${s.coco}`
    expect(await s.sale()).toEqual({ error: 'unavailable_item' })
    const [{ n }] = await root`select (select count(*) from public.orders where establishment_id = ${s.id})::int + (select count(*) from public.tabs where establishment_id = ${s.id})::int as n`
    expect(n).toBe(0)
    // A venda válida depois das recusadas é a de número 1.
    expect(await s.sale({ ...meat(), handed: true })).toMatchObject({ number: 1, cents: 5505 })
    const [item] = await root`select i.progress, i.doneness, i.delivered_by, o.status from public.order_items i join public.orders o on o.id = i.order_id where i.establishment_id = ${s.id}`
    expect(item).toMatchObject({ progress: 'delivered', status: 'delivered', doneness: 'Ao ponto', delivered_by: s.cashier })
  })

  it('sangria, suprimento e fechamento batem com a gaveta', async () => {
    const s = await shop()
    await s.open()
    await s.sale()
    const id = (await s.cash()).open!.id
    const move = (move: string, cents: number, key: string = randomUUID(), user = s.cashier) => s.act({ kind: 'move', id, move, cents, note: 'gelo', key }, user)
    const key = randomUUID()
    expect(await move('withdrawal', 3000, key)).toEqual({ result: 'ok' })
    expect(await move('withdrawal', 3000, key)).toEqual({ result: 'ok' })
    expect(await move('deposit', 500)).toEqual({ result: 'ok' })
    expect(await move('withdrawal', 9501)).toEqual({ result: 'bad' })
    expect((await s.cash()).open).toMatchObject({ withdrawals: 3000, deposits: 500, expected: 9500 })
    expect((await s.cash()).open!.movements).toHaveLength(2)
    expect(await s.act({ kind: 'close', id, counted: 9400, note: '' })).toEqual({ result: 'ok' })
    expect(await s.act({ kind: 'close', id, counted: 9500, note: '' })).toEqual({ result: 'stale' })
    expect(await move('deposit', 500)).toEqual({ result: 'stale' })
    expect(await s.cash()).toMatchObject({ open: null, closed: [{ expected: 9500, counted: 9400 }] })
    expect(await s.sale()).toEqual({ error: 'cash_closed' })
    expect(await s.open(0)).toEqual({ result: 'ok' })
  })

  it('garçom e gente de fora não vendem nem veem o caixa', async () => {
    const s = await shop(), other = await shop()
    await s.open()
    const id = (await s.cash()).open!.id
    for (const user of [s.waiter, other.owner]) {
      expect(await pdv(user, s.id)).toMatchObject({ view: user === s.waiter ? { menu: [{}] } : null, cash: null })
      expect(await s.sale({}, user)).toEqual({ error: 'forbidden' })
      expect(await s.act({ kind: 'open', cents: 0 }, user)).toEqual({ result: 'forbidden' })
      expect(await s.act({ kind: 'move', id, move: 'deposit', cents: 1, note: '', key: randomUUID() }, user)).toEqual({ result: 'forbidden' })
      expect(await s.act({ kind: 'close', id, counted: 0, note: '' }, user)).toEqual({ result: 'forbidden' })
    }
    // Direto na tabela, nem quem usa o PDV.
    for (const table of ['cash_sessions', 'cash_movements']) expect(await errorCode(asUser(s.cashier, sql`select * from public.${sql.identifier(table)}`))).toBe('42501')
    expect(await errorCode(getDb().execute(sql`select public.pdv_view(${s.id})`))).toBe('42501')
  })

  it('garçom lança na conta da mesa, e nada além disso', async () => {
    const s = await shop(), other = await shop()
    await s.open()
    const order = { spotId: s.spot, method: null, cents: 2200 }
    const key = randomUUID()
    expect(await s.sale({ ...order, key }, s.waiter)).toEqual({ number: 1, cents: 2200, closed: false })
    expect(await s.sale({ ...order, key }, s.waiter)).toEqual({ number: 1, cents: 2200, closed: false })
    const [saved] = await root`select status, approved_by, created_by from public.orders where establishment_id = ${s.id}`
    expect(saved).toEqual({ status: 'preparing', approved_by: s.waiter, created_by: s.waiter })
    expect((await listTabs(s.waiter, s.id))[0]).toMatchObject({ status: 'open', total: 2200, paid: 0 })
    // Receber, marcar como entregue, vender no balcão, mudar o preço ou usar a mesa de outro lugar.
    expect(await s.sale({ ...order, method: 'cash' }, s.waiter)).toEqual({ error: 'forbidden' })
    expect(await s.sale({ ...order, handed: true }, s.waiter)).toEqual({ error: 'forbidden' })
    expect(await s.sale({ ...order, spotId: null }, s.waiter)).toEqual({ error: 'forbidden' })
    expect(await s.sale({ ...order, cents: 1 }, s.waiter)).toEqual({ error: 'price' })
    expect(await s.sale({ ...order, spotId: other.spot }, s.waiter)).toEqual({ error: 'gone' })
    for (const role of ['kitchen', 'bar', 'courier'] as const) expect(await s.sale(order, await member(s.id, role))).toEqual({ error: 'forbidden' })
    const [n] = await root`select count(*)::int as n from public.orders where establishment_id = ${s.id}`
    expect(n.n).toBe(1)
  })

  it('o PDV não mostra custo', async () => {
    const s = await shop()
    expect(JSON.stringify((await pdv(s.cashier, s.id)).view)).not.toMatch(/cost|cmv/i)
  })
})

describe('solicitação de cancelamento da equipe', () => {
  it('só o dono libera por vínculo, sem conceder o poder de cancelar', async () => {
    const s = await shop()
    await s.open()
    const key = randomUUID()
    await s.sale({ key })
    const [o] = await root`select id from public.orders where idempotency_key = ${key}`
    const manager = await member(s.id, 'manager')
    const stranger = await member(await newEstablishment(), 'owner')
    const permit = async (actor: string, allowed: boolean) => (await asUser(actor, sql`
      select public.allow_cancel_request(${s.id}, ${s.cashier}, ${allowed}) as r`))[0].r
    const request = async (user: string) => (await asUser(user, sql`
      select public.request_sale_cancel(${s.id}, ${o.id}, false, 'Item lançado em duplicidade') as r`))[0].r
    const resolve = async (user: string) => (await asUser(user, sql`
      select public.resolve_sale_cancel(${o.id}, 'cancel', 'Conferi a duplicidade') as r`))[0].r
    expect(await permit(manager, true)).toBe('forbidden')
    expect(await permit(stranger, true)).toBe('forbidden')
    expect(await request(s.cashier)).toBe('forbidden')
    expect(await permit(s.owner, true)).toBe('ok')
    expect(await request(s.waiter)).toBe('forbidden')
    expect(await permit(s.owner, false)).toBe('ok')
    expect(await request(s.cashier)).toBe('forbidden')
    expect(await permit(s.owner, true)).toBe('ok')
    expect((await Promise.all([request(s.cashier), request(s.cashier)])).sort()).toEqual(['ok', 'stale'])
    expect(await resolve(s.cashier)).toBe('forbidden')
    expect(await resolve(stranger)).toBe('forbidden')
    expect((await root`select status from public.orders where id = ${o.id}`)[0].status).toBe('preparing')
    expect(await resolve(s.owner)).toBe('ok')
    expect(await resolve(manager)).toBe('stale')
    expect((await root`select status from public.orders where id = ${o.id}`)[0].status).toBe('cancelled')
  })

  it('a gestão registra a análise da venda entregue sem cancelar nem mexer no caixa', async () => {
    const s = await shop()
    await s.open()
    const key = randomUUID()
    await s.sale({ handed: true, key })
    await asUser(s.owner, sql`select public.allow_cancel_request(${s.id}, ${s.cashier}, true)`)
    const ask = (why: string) => asUser(s.cashier, sql`select public.request_sale_cancel(${s.id}, ${key}, true, ${why}) as r`)
    expect((await ask('curto'))[0].r).toBe('bad')
    expect((await ask('Cliente pediu a revisão'))[0].r).toBe('ok')
    const queue = (actor: string) => asUser(actor, sql`select public.sale_requests(${s.id}, '{}'::uuid[])->'queue' as q`)
    expect((await queue(s.cashier))[0].q).toEqual([])
    expect((await queue(s.owner))[0].q).toMatchObject([{ delivered: true, number: 1 }])
    const [o] = await root`select id from public.orders where idempotency_key = ${key}`
    const decide = (choice: string) => asUser(s.owner, sql`
      select public.resolve_sale_cancel(${o.id}, ${choice}, 'Venda conferida no balcão') as r`)
    expect((await decide('cancel'))[0].r).toBe('stale')
    expect((await decide('review'))[0].r).toBe('ok')
    expect((await queue(s.owner))[0].q).toEqual([])
    expect((await root`select status from public.orders where id = ${o.id}`)[0].status).toBe('delivered')
    expect((await s.cash()).open?.cash).toBe(2000)
  })
})

describe('checkout online do PDV', () => {
  const connect = async (s: Awaited<ReturnType<typeof shop>>) => {
    expect(await saveAccount(s.owner, s.id, {
      access_token: 'APP_USR-dono', refresh_token: 'TG-dono', user_id: '9', expires_in: 15552000, public_key: 'APP_USR-publica',
    })).toBe('ok')
  }

  it('exige caixa, conta, operador e preço corretos e não registra uma venda manual com a mesma chave', async () => {
    const s = await shop()
    const key = randomUUID()
    const online = { method: 'online', key }
    expect(await s.sale(online)).toEqual({ error: 'cash_closed' })
    await s.open()
    expect(await s.sale(online)).toEqual({ error: 'offline' })
    await connect(s)
    expect(await s.sale(online, s.waiter)).toEqual({ error: 'forbidden' })
    expect(await s.sale({ ...online, handed: true })).toEqual({ error: 'invalid' })
    expect(await s.sale({ ...online, cents: 1 })).toEqual({ error: 'price' })
    expect(await s.sale(online)).toMatchObject({ closed: false })
    expect(await s.sale({ key })).toEqual({ error: 'invalid' })
    expect(await checkout(s.waiter, s.id, key)).toBeNull()
    expect(await checkout(s.owner, s.id, key)).toBeNull()
    expect(await checkout(s.cashier, (await shop()).id, key)).toBeNull()
    expect(await startPdvPayment(s.cashier, s.id, key, { kind: 'pix', cents: 1, key: randomUUID() })).toEqual({ result: 'invalid' })
    expect(await root`select id from public.online_charges where establishment_id = ${s.id}`).toHaveLength(0)
  })

  it('avisa sobre venda semelhante em duas abas e permite confirmar outra venda', async () => {
    const s = await shop()
    await s.open()
    await connect(s)
    const sales = [randomUUID(), randomUUID()].map((key) => ({ key, method: 'online' }))
    const answers = await Promise.all(sales.map((sale) => s.sale(sale)))
    const index = answers.findIndex((answer) => 'similar' in answer)
    expect(index).toBeGreaterThanOrEqual(0)
    const separateFrom = sales[1 - index].key
    expect(answers[index]).toMatchObject({ similar: { key: separateFrom, number: 1, cents: 2000 } })
    expect(await s.sale()).toMatchObject({ similar: { key: separateFrom } })
    expect(await root`select id from public.orders where establishment_id = ${s.id}`).toHaveLength(1)
    expect(await s.sale({ ...sales[index], separateFrom })).toMatchObject({ number: 2 })
    expect(await s.sale(sales[1 - index])).toMatchObject({ number: 1 })
  })

  it.each(['pix', 'card'])('reserva e recebe uma vez com %s mesmo com envios simultâneos', async (kind) => {
    const mp = await fakeMercadoPago()
    try {
      const s = await shop()
      await connect(s)
      await s.open()
      await protectPayments(s.id, 'completa')
      const key = randomUUID()
      const cents = kind === 'card' ? 2200 : 2000
      const sale = { method: 'online', key, cents, spotId: kind === 'card' ? s.spot : null }
      const first = await s.sale(sale)
      expect(first).toMatchObject({ number: 1, closed: false })
      expect(await s.sale(sale)).toEqual(first)
      expect((await pdv(s.cashier, s.id)).view.checkouts).toMatchObject([{ key, cents }])
      expect(await checkout(s.cashier, s.id, key)).toMatchObject({ cents, paid: null, blocked: false })
      const body = { kind, cents, key: randomUUID(), token: 'tok_teste_123', method: 'master', type: 'credit_card' }
      const start = () => startPdvPayment(s.cashier, s.id, key, body)
      const answers = await Promise.all([start(), start()])
      expect(answers).toContainEqual({ result: 'ok' })
      expect(mp.orders).toHaveLength(1)
      if (kind === 'pix') {
        expect(await checkout(s.cashier, s.id, key)).toMatchObject({ paid: null, charge: { kind, qr: expect.stringMatching(/^data:image/) } })
        expect((await s.cash()).open?.pix).toBe(0)
        expect(await startPdvPayment(s.cashier, s.id, key, { ...body, key: randomUUID() })).toEqual({ result: 'waiting' })
        mp.pay(mp.orders[0])
        await root`update public.online_charges set checked_at = null where establishment_id = ${s.id}`
        await reconcile({ establishmentId: s.id })
      }
      expect(await checkout(s.cashier, s.id, key)).toMatchObject({ paid: kind, cents })
      expect(await start()).toEqual({ result: 'ok' })
      expect(mp.orders).toHaveLength(1)
      expect((await s.cash()).open?.[kind as 'pix' | 'card']).toBe(cents)
      expect(await root`select id from public.payments where establishment_id = ${s.id}`).toHaveLength(1)
    } finally {
      await mp.close()
    }
  })
})
