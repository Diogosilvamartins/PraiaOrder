/**
 * Recebimento presencial e entrega com cobrança online em aberto (T52 e T53, RF-06, RF-07, RF-24, RF-29, RF-41,
 * RF-45, RNF-01, RNF-05 e CT-06 da SPEC pagamentos-duplicados-mercado-pago).
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import { moneyAct } from '@/features/online-payment/resolve'
import { pdvAct } from '@/features/pdv/pdv'
import { act } from '@/features/service/staff'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, protectPayments, root } from './helpers'

const REASON = 'Cliente diz que já pagou pelo celular'
const COUNTER = ['owner', 'manager', 'cashier', 'waiter'] as const
type Level = 'desligada' | 'online' | 'completa'

const server = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r as T
const call = async <T = string>(user: string, query: ReturnType<typeof sql>) => (await asUser(user, query))[0].r as T

/** Barraca sem taxa de serviço, com conta conectada, delivery de R$ 5,00, caixa aberto e a equipe toda. */
async function makePlace(level: Level = 'completa') {
  const id = await newEstablishment()
  const [{ queue_code: code }] = await root`update public.establishments set service_percent = 0, delivery_enabled = true,
    delivery_fee_cents = 500 where id = ${id} returning queue_code`
  const owner = await member(id, 'owner')
  const [manager, cashier, waiter, courier] = await Promise.all(
    (['manager', 'cashier', 'waiter', 'courier'] as const).map((role) => member(id, role)))
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const product = async (cents: number) => (await root`insert into public.products (establishment_id, category_id, name, price_cents)
    values (${id}, ${category.id}, ${`Isca ${randomUUID()}`}, ${cents}) returning id`)[0].id as string
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  await asUser(owner, sql`select public.save_payment_account(${id}, '9001', 'cifrado', 'cifrado', now() + interval '90 days', 'APP_USR-publica')`)
  await asUser(owner, sql`select public.open_cash(${id}, 0)`)
  if (level !== 'desligada') await protectPayments(id, level)
  const items = async (cents: number) => JSON.stringify([{ productId: await product(cents), quantity: 1, optionIds: [] }])
  let spots = 0
  /** Mesa nova com um cliente e um pedido por preço (um de R$ 40,00, por padrão). */
  const table = async (prices = [4000]) => {
    const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', ${String(++spots)}) returning id, qr_token`
    const join = async () => {
      const hash = randomUUID()
      await server(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null}) as r`)
      await identifyCustomer(hash)
      return hash
    }
    const hash = await join()
    const orders: string[] = []
    for (const cents of prices) {
      await server(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${await items(cents)}::jsonb, '') as r`)
      const [order] = await root`select id from public.orders where establishment_id = ${id} order by number desc limit 1`
      orders.push(order.id as string)
    }
    const [{ tab_id: tab }] = await root`select tab_id from public.orders where id = ${orders[0]}`
    return { hash, join, spot: spot.id as string, tab: tab as string, orders }
  }
  /** Entrega de R$ 45,00 (com a taxa), já na rua com o entregador. */
  const delivery = async () => {
    const hash = randomUUID()
    const dest = JSON.stringify({ name: 'Ana', whatsapp: `55739${Math.floor(10_000_000 + Math.random() * 89_999_999)}`, address: 'Rua do Porto, 12', pay: 'online' })
    const { id: order } = await server<{ id: string }>(sql`select private.place_delivery(${code}, ${hash}, ${randomUUID()}::uuid,
      ${dest}::jsonb, ${await items(4000)}::jsonb, '') as r`)
    await root`update public.orders set status = 'ready' where id = ${order}`
    expect(await call(courier, sql`select public.delivery_step(${order}, 'take') as r`)).toBe('ok')
    const [{ tab_id: tab }] = await root`select tab_id from public.orders where id = ${order}`
    return { hash, order, tab: tab as string }
  }
  return { id, owner, manager, cashier, waiter, courier, product, table, delivery }
}
type Place = Awaited<ReturnType<typeof makePlace>>

/** Cobrança online sem resultado: o valor fica reservado. */
async function reserve(hash: string, cents: number, order: string | null = null) {
  const started = await server<{ id?: string; error?: string }>(
    sql`select private.start_charge(${hash}, 1, 'pix', ${order}::uuid, ${cents}::integer) as r`)
  expect(started.error).toBeUndefined()
  return started.id!
}
const move = (charge: string, to: string) => server(sql`select private.move_charge(${charge}, ${to}, 'screen') as r`)
const pay = (user: string, tab: string, cents: number, key: string = randomUUID()) =>
  call(user, sql`select public.add_payment(${tab}, 'cash', ${cents}, ${key}) as r`)
const done = (user: string, order: string) => call(user, sql`select public.delivery_step(${order}, 'done', null, 'cash') as r`)
const authorize = (user: string, order: string, why: string | null = REASON, evidence: string | null = null) =>
  call(user, sql`select public.deliver_with_debt(${order}, ${why}, ${evidence}) as r`)
const paid = async (tab: string) => (await root`select coalesce(sum(amount_cents), 0)::int as paid from public.payments
  where tab_id = ${tab} and voided_at is null`)[0].paid as number
const tabRow = async (tab: string) => (await root`select status from public.tabs where id = ${tab}`)[0]
const deliveryRow = async (order: string) => (await root`select d.status, o.status as "order" from public.deliveries d
  join public.orders o on o.id = d.order_id where d.order_id = ${order}`)[0]
const moves = async (tab: string) => Array.from(await root`select kind, cents from public.tab_debt_moves where tab_id = ${tab} order by id`)
const actions = async (tab: string) => Array.from(await root`select action, actor_id, actor_role, reason, evidence, cents
  from public.money_actions where tab_id = ${tab} order by created_at`)

type Board = { level: Level; deliveries: { id: string; refundDue: number; reserved: number; due: number }[] }
type Pdv = { level: Level; spots: { id: string; refundDue: number }[] }
const board = async (p: Place, user: string, order: string) => {
  const view = await call<Board>(user, sql`select public.delivery_board(${p.id}) as r`)
  return { level: view.level, ...view.deliveries.find((d) => d.id === order)! }
}
const pdvView = async (p: Place, spot: string) => {
  const view = await call<Pdv>(p.cashier, sql`select public.pdv_view(${p.id}) as r`)
  return { level: view.level, ...view.spots.find((s) => s.id === spot)! }
}

describe('recebimento na comanda (RF-06, RF-07)', () => {
  it.each(COUNTER)('em completa, %s recebe R$ 10,00 e não recebe R$ 10,01', async (role) => {
    const p = await makePlace()
    const t = await p.table()
    await reserve(t.hash, 3000)
    expect(await pay(p[role], t.tab, 1001)).toBe('bad')
    expect(await paid(t.tab)).toBe(0)
    expect(await pay(p[role], t.tab, 1000)).toBe('ok')
    expect(await paid(t.tab)).toBe(1000)
    expect(await tabRow(t.tab)).toEqual({ status: 'open' })
  })

  it.each(['desligada', 'online'] as const)('em %s, vale a regra atual: a equipe recebe o valor reservado', async (level) => {
    const p = await makePlace(level)
    const t = await p.table()
    await reserve(t.hash, 3000)
    expect(await pay(p.cashier, t.tab, 1001)).toBe('ok')
    expect(await paid(t.tab)).toBe(1001)
  })

  it('com a comanda inteira reservada, nada é recebido; a prova de não cobrança libera', async () => {
    const p = await makePlace()
    const t = await p.table()
    const charge = await reserve(t.hash, 4000)
    expect(await pay(p.owner, t.tab, 1)).toBe('bad')
    await move(charge, 'not_sent')
    expect(await pay(p.owner, t.tab, 4000)).toBe('closed')
  })

  it('repetir o mesmo recebimento devolve ok, mesmo que uma cobrança tenha reservado o resto', async () => {
    const p = await makePlace()
    const t = await p.table()
    const key = randomUUID()
    expect(await pay(p.cashier, t.tab, 1000, key)).toBe('ok')
    await reserve(t.hash, 3000)
    expect(await pay(p.cashier, t.tab, 1000, key)).toBe('ok')
    expect(await paid(t.tab)).toBe(1000)
  })

  it('o nível é lido depois da trava da comanda', async () => {
    const p = await makePlace('online')
    const t = await p.table()
    await reserve(t.hash, 4000)
    let result: Promise<string> | undefined
    await root.begin(async (tx) => {
      await tx`select 1 from public.tabs where id = ${t.tab} for update`
      result = pay(p.cashier, t.tab, 4000)
      // Dá tempo de o recebimento chegar à trava antes de o nível subir.
      await new Promise((resolve) => setTimeout(resolve, 300))
      await protectPayments(p.id, 'completa')
    })
    expect(await result).toBe('bad')
  })
})

describe('venda do PDV em mesa (RF-06)', () => {
  /** Total de R$ 25,00 com `reserved` centavos reservados: o pedido de R$ 15,00 foi cancelado depois da cobrança. */
  async function overReserved(level: Level, reserved = 4000) {
    const p = await makePlace(level)
    const t = await p.table([2500, 1500])
    await reserve(t.hash, reserved)
    expect(await call(p.owner, sql`select public.cancel_order(${t.orders[1]}, ${REASON}) as r`)).toBe('ok')
    return { p, t }
  }
  const sale = async (p: Place, spot: string, method: string | null = 'cash', key: string = randomUUID()) => {
    const items = JSON.stringify([{ productId: await p.product(1000), quantity: 1, optionIds: [] }])
    return call<Record<string, unknown>>(p.cashier, sql`select public.pdv_sale(${p.id}, ${key}, ${items}::jsonb, '', ${spot}::uuid,
      ${'Mesa'}, ${method}, 1000, false) as r`)
  }
  const orders = async (tab: string) => (await root`select count(*)::int as n from public.orders where tab_id = ${tab}`)[0].n as number

  it.each([4000, 3000])('em completa, com R$ %i reservados, a venda que não cabe é recusada inteira', async (reserved) => {
    const { p, t } = await overReserved('completa', reserved)
    const key = randomUUID()
    expect(await sale(p, t.spot, 'cash', key)).toEqual({ error: 'reserved' })
    expect(await orders(t.tab)).toBe(2)
    expect(await paid(t.tab)).toBe(0)
    expect((await root`select count(*)::int as n from public.orders where establishment_id = ${p.id} and idempotency_key = ${key}`)[0].n).toBe(0)
  })

  it('em completa, a venda sem pagamento é lançada', async () => {
    const { p, t } = await overReserved('completa')
    expect(await sale(p, t.spot, null)).toMatchObject({ cents: 1000 })
    expect(await orders(t.tab)).toBe(3)
    expect(await paid(t.tab)).toBe(0)
  })

  it('em completa, a venda que cabe no disponível é recebida', async () => {
    const p = await makePlace()
    const t = await p.table()
    await reserve(t.hash, 4000)
    expect(await sale(p, t.spot)).toMatchObject({ cents: 1000, closed: false })
    expect(await paid(t.tab)).toBe(1000)
  })

  it.each(['desligada', 'online'] as const)('em %s, vale a regra atual', async (level) => {
    const { p, t } = await overReserved(level)
    expect(await sale(p, t.spot)).toMatchObject({ cents: 1000 })
    expect(await paid(t.tab)).toBe(1000)
  })
})

describe('entrega concluída (RF-29)', () => {
  it('em completa, com cobrança não resolvida, ninguém conclui nem recebe', async () => {
    const p = await makePlace()
    const d = await p.delivery()
    await reserve(d.hash, 4500, d.order)
    for (const user of [p.courier, p.owner, p.manager, p.cashier, p.waiter]) expect(await done(user, d.order)).toBe('pending_online')
    expect(await call(p.courier, sql`select public.delivery_step(${d.order}, 'done') as r`)).toBe('pending_online')
    expect(await paid(d.tab)).toBe(0)
    expect(await deliveryRow(d.order)).toEqual({ status: 'out', order: 'ready' })
  })

  it('em completa, sem cobrança em aberto, a porta recebe como hoje', async () => {
    const p = await makePlace()
    const d = await p.delivery()
    const charge = await reserve(d.hash, 4500, d.order)
    await move(charge, 'not_sent')
    expect(await done(p.courier, d.order)).toBe('ok')
    expect(await paid(d.tab)).toBe(4500)
  })

  it.each(['desligada', 'online'] as const)('em %s, vale a regra atual', async (level) => {
    const p = await makePlace(level)
    const d = await p.delivery()
    await reserve(d.hash, 4500, d.order)
    expect(await done(p.courier, d.order)).toBe('ok')
    expect(await paid(d.tab)).toBe(4500)
  })
})

describe('entrega com pendência (RF-29, RF-45)', () => {
  async function pendingDelivery(level: Level = 'completa') {
    const p = await makePlace(level)
    const d = await p.delivery()
    const charge = await reserve(d.hash, 4500, d.order)
    return { p, d, charge }
  }

  it.each(['owner', 'manager'] as const)('%s conclui a entrega, com autor e justificativa registrados', async (role) => {
    const { p, d, charge } = await pendingDelivery()
    expect(await authorize(p[role], d.order)).toBe('ok')
    expect(await deliveryRow(d.order)).toEqual({ status: 'done', order: 'delivered' })
    expect((await root`select bool_and(progress = 'delivered') as r from public.order_items where order_id = ${d.order}`)[0].r).toBe(true)
    expect(await tabRow(d.tab)).toEqual({ status: 'closed' })
    expect(await paid(d.tab)).toBe(0)
    expect(await moves(d.tab)).toEqual([{ kind: 'released', cents: 4500 }])
    expect((await root`select charge_ids from public.tab_debt_moves where tab_id = ${d.tab}`)[0].charge_ids).toEqual([charge])
    expect(await actions(d.tab)).toEqual([{ action: 'delivery.with_debt', actor_id: p[role], actor_role: role, reason: REASON, evidence: null, cents: 4500 }])
    // A cobrança continua em conciliação.
    expect((await root`select status from public.online_charges where id = ${charge}`)[0].status).toBe('creating')
    const watch = await call<{ debts: Record<string, unknown>[] }>(p.owner, sql`select public.money_watch(${p.id}) as r`)
    expect(watch.debts).toMatchObject([{ tabId: d.tab, cents: 4500, reason: REASON, charges: 1 }])
    expect(await authorize(p[role], d.order)).toBe('stale')
  })

  it('crédito posterior entra na comanda original e encerra a pendência', async () => {
    const { p, d, charge } = await pendingDelivery()
    expect(await authorize(p.owner, d.order)).toBe('ok')
    await move(charge, 'approved')
    expect(await paid(d.tab)).toBe(4500)
    expect(await moves(d.tab)).toEqual([{ kind: 'released', cents: 4500 }, { kind: 'payment', cents: -4500 }])
  })

  it('a saída não depende do nível', async () => {
    const { p, d } = await pendingDelivery('online')
    expect(await authorize(p.owner, d.order, REASON, 'Comprovante mostrado na porta')).toBe('ok')
    expect((await actions(d.tab))[0].evidence).toBe('Comprovante mostrado na porta')
  })

  it('os demais papéis, outra barraca e o servidor sem usuário são recusados', async () => {
    const { p, d } = await pendingDelivery()
    const other = await makePlace()
    for (const user of [p.courier, p.cashier, p.waiter, other.owner]) expect(await authorize(user, d.order)).toBe('forbidden')
    expect(await authorize(p.owner, randomUUID())).toBe('forbidden')
    expect(await errorCode(getDb().execute(sql`select public.deliver_with_debt(${d.order}, ${REASON}, null)`))).toBe('42501')
    expect(await deliveryRow(d.order)).toEqual({ status: 'out', order: 'ready' })
    expect(await moves(d.tab)).toEqual([])
  })

  it('sem justificativa válida, nada muda', async () => {
    const { p, d } = await pendingDelivery()
    for (const why of [null, '', 'curta']) expect(await authorize(p.owner, d.order, why)).toBe('bad')
    expect(await deliveryRow(d.order)).toEqual({ status: 'out', order: 'ready' })
    expect(await actions(d.tab)).toEqual([])
  })

  it('sem cobrança não resolvida nem saldo por estorno, ou fora da rua, não há o que autorizar', async () => {
    const p = await makePlace()
    const d = await p.delivery()
    expect(await authorize(p.owner, d.order)).toBe('stale')
    await reserve(d.hash, 4500, d.order)
    expect(await call(p.courier, sql`select public.delivery_step(${d.order}, 'back') as r`)).toBe('ok')
    expect(await authorize(p.owner, d.order)).toBe('stale')
    expect(await moves(d.tab)).toEqual([])
  })

  it('cobrança em aberto numa entrega já quitada: conclui sem criar pendência', async () => {
    const { p, d } = await pendingDelivery('online')
    expect(await pay(p.cashier, d.tab, 4500)).toBe('closed')
    await protectPayments(p.id, 'completa')
    expect(await done(p.courier, d.order)).toBe('pending_online')
    expect(await authorize(p.owner, d.order)).toBe('ok')
    expect(await deliveryRow(d.order)).toEqual({ status: 'done', order: 'delivered' })
    expect(await moves(d.tab)).toEqual([])
    expect(await actions(d.tab)).toMatchObject([{ action: 'delivery.with_debt', cents: 0 }])
  })

  it('saldo por estorno de entrega paga e encerrada: usa a pendência que o estorno abriu', async () => {
    const p = await makePlace()
    const d = await p.delivery()
    const charge = await reserve(d.hash, 4500, d.order)
    await move(charge, 'approved')
    await server(sql`select private.charge_returned(${charge}, 1000, false) as r`)
    expect(await board(p, p.courier, d.order)).toMatchObject({ level: 'completa', refundDue: 1000, due: 1000 })
    expect(await authorize(p.owner, d.order)).toBe('ok')
    expect(await deliveryRow(d.order)).toEqual({ status: 'done', order: 'delivered' })
    expect(await moves(d.tab)).toEqual([{ kind: 'refunded', cents: 1000 }])
    expect(await actions(d.tab)).toMatchObject([{ action: 'delivery.with_debt', cents: 1000 }])
    // Nada novo foi recebido; a devolução fica fora dos pagamentos.
    expect(await paid(d.tab)).toBe(4500)
  })

  it('saldo por estorno de comanda aberta vira pendência com tudo o que falta', async () => {
    const p = await makePlace()
    const d = await p.delivery()
    await root`update public.tabs set refund_due_cents = 1000 where id = ${d.tab}`
    expect(await board(p, p.owner, d.order)).toMatchObject({ refundDue: 1000, due: 4500 })
    expect(await authorize(p.manager, d.order)).toBe('ok')
    expect(await moves(d.tab)).toEqual([{ kind: 'released', cents: 4500 }])
    expect((await root`select refund_due_cents from public.tabs where id = ${d.tab}`)[0].refund_due_cents).toBe(0)
  })
})

describe('o que as telas da equipe recebem', () => {
  it.each(['desligada', 'online', 'completa'] as const)('PDV e Entregas trazem o nível %s e o saldo por estorno zerado', async (level) => {
    const p = await makePlace(level)
    const t = await p.table()
    const d = await p.delivery()
    expect(await pdvView(p, t.spot)).toMatchObject({ level, refundDue: 0 })
    expect(await board(p, p.courier, d.order)).toMatchObject({ level, refundDue: 0 })
  })

  it('o PDV mostra o saldo por estorno da mesa', async () => {
    const p = await makePlace()
    const t = await p.table()
    const charge = await reserve(t.hash, 2000)
    await move(charge, 'approved')
    await server(sql`select private.charge_returned(${charge}, 500, false) as r`)
    expect(await pdvView(p, t.spot)).toMatchObject({ refundDue: 500 })
  })
})

describe('resultados no app (CT-06)', () => {
  it('a entrega responde pending_online, e a venda do PDV, reserved', async () => {
    const p = await makePlace()
    const d = await p.delivery()
    await reserve(d.hash, 4500, d.order)
    expect(await act(p.courier, { kind: 'deliver', id: d.order, step: 'done', method: 'cash' })).toBe('pending_online')
    const t = await p.table([2500, 1500])
    await reserve(t.hash, 4000)
    expect(await act(p.owner, { kind: 'cancel', id: t.orders[1], reason: REASON })).toBe('ok')
    expect(await pdvAct(p.cashier, p.id, {
      kind: 'sale', key: randomUUID(), note: '', spotId: t.spot, place: 'Mesa', method: 'cash', cents: 1000, handed: false,
      items: [{ productId: await p.product(1000), quantity: 1, optionIds: [] }],
    })).toEqual({ error: 'reserved' })
  })

  it('a ação deliver-with-debt conclui a entrega, com o papel conferido pelo banco', async () => {
    const p = await makePlace()
    const d = await p.delivery()
    await reserve(d.hash, 4500, d.order)
    const action = { kind: 'deliver-with-debt', id: d.order, reason: REASON }
    expect(await moneyAct(p.courier, p.id, action)).toEqual({ result: 'forbidden' })
    expect(await moneyAct(p.owner, p.id, { ...action, cents: 1 })).toEqual({ result: 'bad' })
    expect(await moneyAct(p.owner, p.id, { kind: 'deliver-with-debt', id: d.order })).toEqual({ result: 'bad' })
    expect(await deliveryRow(d.order)).toEqual({ status: 'out', order: 'ready' })
    expect(await moneyAct(p.owner, p.id, { ...action, evidence: 'Comprovante mostrado na porta' })).toEqual({ result: 'ok' })
    expect(await deliveryRow(d.order)).toEqual({ status: 'done', order: 'delivered' })
    expect(await moneyAct(p.owner, p.id, action)).toEqual({ result: 'stale' })
  })
})

const RUNS = 100
const LEVELS = ['desligada', 'online', 'completa'] as const
type Race = { hash: string; tab: string; order: string | null; value: number; counter: () => Promise<string | Record<string, unknown>> }
/** As 3 vias de recebimento presencial, cada uma numa comanda nova. */
const VIAS: [string, (p: Place) => Promise<Race>][] = [
  ['comanda', async (p) => {
    const t = await p.table()
    return { hash: t.hash, tab: t.tab, order: null, value: 4000, counter: () => pay(p.cashier, t.tab, 4000) }
  }],
  ['PDV em mesa', async (p) => {
    const t = await p.table()
    const items = JSON.stringify([{ productId: await p.product(1000), quantity: 1, optionIds: [] }])
    return { hash: t.hash, tab: t.tab, order: null, value: 4000, counter: () => call<Record<string, unknown>>(p.cashier,
      sql`select public.pdv_sale(${p.id}, ${randomUUID()}, ${items}::jsonb, '', ${t.spot}::uuid, 'Mesa', 'cash', 1000, false) as r`) }
  }],
  ['entrega', async (p) => {
    // O banco aceita 40 pedidos de delivery por barraca a cada 10 minutos.
    await root`update public.deliveries set created_at = created_at - interval '1 hour' where establishment_id = ${p.id}`
    const d = await p.delivery()
    return { hash: d.hash, tab: d.tab, order: d.order, value: 4500, counter: () => done(p.courier, d.order) }
  }],
]

describe.each(LEVELS)('cobrança online e recebimento presencial ao mesmo tempo, nível %s (RNF-01)', (level) => {
  it.each(VIAS)(`${RUNS} vezes pela via %s: sem deadlock e, em completa, nunca acima do total`, async (_, prepare) => {
    const p = await makePlace(level)
    let over = 0
    for (let i = 0; i < RUNS; i++) {
      const race = await prepare(p)
      const online = () => server<{ id?: string; error?: string }>(
        sql`select private.start_charge(${race.hash}, 1, 'pix', ${race.order}::uuid, null::integer) as r`)
      // Alterna quem sai na frente. Um deadlock derruba o `Promise.all`.
      if (i % 2) await Promise.all([online(), race.counter()])
      else await Promise.all([race.counter(), online()])
      const [money] = await root`select total, paid, reserved from private.tab_money(${race.tab})`
      if (money.paid + money.reserved > money.total) over++
    }
    // Abaixo de `completa`, a equipe recebe o que já está reservado (D2): a corrida só não pode travar.
    if (level === 'completa') expect(over).toBe(0)
  }, 240_000)
})
