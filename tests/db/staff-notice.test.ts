/**
 * Leituras da migração `20261227000011_staff_notice` (T32 e T33 da SPEC pagamentos-duplicados-mercado-pago):
 * o que a tela do cliente recebe e o reservado que a equipe vê. Só leitura.
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import { asUser, identifyCustomer, member, newEstablishment, protectPayments, root } from './helpers'

const server = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r as T

/** Barraca com conta conectada e delivery ligado. Cada pedido custa R$ 40,00, sem taxa de serviço. */
async function makePlace() {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = 0, delivery_enabled = true where id = ${id}`
  const owner = await member(id, 'owner')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  await asUser(owner, sql`select public.save_payment_account(${id}, '9001', 'cifrado', 'cifrado', now() + interval '90 days', 'APP_USR-publica')`)
  const items = JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])
  let spots = 0
  /** Mesa nova com um cliente e um pedido. */
  const table = async () => {
    const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', ${String(++spots)}) returning id, qr_token`
    const join = async () => {
      const hash = randomUUID()
      await server(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null}) as r`)
      await identifyCustomer(hash)
      return hash
    }
    const hash = await join()
    await server(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${items}::jsonb, '') as r`)
    const [order] = await root`select id, tab_id from public.orders where establishment_id = ${id} order by number desc limit 1`
    return { hash, join, spot: spot.id as string, order: order.id as string, tab: order.tab_id as string }
  }
  return { id, owner, product: product.id as string, table }
}

type Started = { id: string; error?: string }
const charge = (hash: string, kind: 'pix' | 'card' = 'pix', cents = 4000) =>
  server<Started>(sql`select private.start_charge(${hash}, 1, ${kind}, ${null}::uuid, ${cents}::integer) as r`)
const move = (id: string, to: string, order: string | null = null) =>
  server(sql`select private.move_charge(${id}, ${to}, 'send', ${null}, ${order}, ${to === 'waiting_pix' ? 'codigo-pix' : null}) as r`)
const customerTab = (hash: string) => server<Record<string, unknown>>(sql`select private.customer_tab(${hash}) as r`)

describe('o que a tela do cliente recebe', () => {
  it('mantém o que liga o pagamento pelo celular: chave do dono, chave pública e pedido de maquininha', async () => {
    const p = await makePlace()
    const t = await p.table()
    expect(await customerTab(t.hash)).toMatchObject({ selfPay: true, publicKey: 'APP_USR-publica', wantsCard: false, pix: true })
    await root`update public.establishments set customer_pays = false where id = ${p.id}`
    expect(await customerTab(t.hash)).toMatchObject({ selfPay: false })
  })

  it('o acompanhamento do delivery devolve a chave pública', async () => {
    const p = await makePlace()
    const [{ queue_code: code }] = await root`select queue_code from public.establishments where id = ${p.id}`
    const hash = randomUUID()
    const items = JSON.stringify([{ productId: p.product, quantity: 1, optionIds: [] }])
    const dest = JSON.stringify({ name: 'Ana', whatsapp: '5573999990000', address: 'Rua do Porto, 12', pay: 'online' })
    const made = await server<{ id: string }>(sql`select private.place_delivery(${code}, ${hash}, ${randomUUID()}::uuid, ${dest}::jsonb, ${items}::jsonb, '') as r`)
    expect(await server(sql`select private.delivery_track(${code}, ${hash}, ${made.id}) as r`)).toMatchObject({ publicKey: 'APP_USR-publica', ended: null })
  })

  it.each(['refused', 'expired', 'cancelled'] as const)('diz como terminou a última tentativa: %s', async (state) => {
    const p = await makePlace()
    const t = await p.table()
    await protectPayments(p.id, 'online')
    const { id } = await charge(t.hash)
    await move(id, 'waiting_pix', `ORD-${id}`)
    expect(await customerTab(t.hash)).toMatchObject({ ended: null })
    await move(id, state)
    expect(await customerTab(t.hash)).toMatchObject({ ended: { id, state, kind: 'pix', cents: 4000 }, attempt: null })
    // A outra pessoa da mesa não fica sabendo.
    expect(await customerTab(await t.join())).toMatchObject({ ended: null })
  })

  it('uma tentativa nova tira o aviso, e tentativa que não saiu não vira aviso', async () => {
    const p = await makePlace()
    const t = await p.table()
    const first = await charge(t.hash)
    await move(first.id, 'refused')
    const second = await charge(t.hash, 'pix', 1000)
    expect(await customerTab(t.hash)).toMatchObject({ ended: null })
    await move(second.id, 'not_sent')
    expect(await customerTab(t.hash)).toMatchObject({ ended: null })
  })
})

const ROLES = ['manager', 'waiter', 'cashier', 'courier', 'bar'] as const
type Row = Record<string, unknown>
const NOTICE = ['reserved', 'available', 'pixOpen', 'pix']
const without = (row: Row) => Object.fromEntries(Object.entries(row).filter(([key]) => !NOTICE.includes(key)))

/** Barraca com a equipe toda e um pedido de delivery pronto para sair. */
async function staffed() {
  const p = await makePlace()
  const people = Object.fromEntries(await Promise.all(ROLES.map(async (r) => [r, await member(p.id, r)]))) as Record<(typeof ROLES)[number], string>
  const as = async <T>(user: string, query: ReturnType<typeof sql>) => (await asUser(user, query))[0].r as T
  const tab = async (user: string, id: string) => (await as<Row[]>(user, sql`select public.list_tabs(${p.id}) as r`)).find((t) => t.id === id)!
  const spot = async (user: string, id: string) =>
    (await as<{ spots: Row[] }>(user, sql`select public.pdv_view(${p.id}) as r`)).spots.find((s) => s.id === id)!
  const delivery = async () => {
    const [{ queue_code: code }] = await root`select queue_code from public.establishments where id = ${p.id}`
    const hash = randomUUID()
    const items = JSON.stringify([{ productId: p.product, quantity: 1, optionIds: [] }])
    const dest = JSON.stringify({ name: 'Ana', whatsapp: '5573999990000', address: 'Rua do Porto, 12', pay: 'online' })
    const { id } = await server<{ id: string }>(sql`select private.place_delivery(${code}, ${hash}, ${randomUUID()}::uuid, ${dest}::jsonb, ${items}::jsonb, '') as r`)
    await root`update public.orders set status = 'ready' where id = ${id}`
    return { hash, order: id }
  }
  const card = async (user: string, order: string) =>
    (await as<{ deliveries: Row[] }>(user, sql`select public.delivery_board(${p.id}) as r`)).deliveries.find((d) => d.id === order)!
  return { ...p, ...people, as, tab, spot, delivery, card }
}

describe('o reservado que a equipe vê', () => {
  it('sem cobrança em aberto, tudo está disponível e não há Pix', async () => {
    const p = await staffed()
    const t = await p.table()
    for (const role of [p.owner, p.cashier, p.waiter]) {
      expect(await p.tab(role, t.tab)).toMatchObject({ reserved: 0, available: 4000, pixOpen: false })
      expect(await p.spot(role, t.spot)).toMatchObject({ reserved: 0, available: 4000, pixOpen: false })
    }
  })

  it.each([null, 'online'] as const)('com a proteção %s, o reservado aparece; só dono e gerente recebem o id do Pix, sem o código', async (level) => {
    const p = await staffed()
    const t = await p.table()
    if (level) await protectPayments(p.id, level)
    const { id } = await charge(t.hash, 'pix', 3000)
    await move(id, 'waiting_pix', `ORD-${id}`)
    const expected = { reserved: 3000, available: 1000, pixOpen: true }
    for (const role of [p.owner, p.manager]) {
      expect(await p.tab(role, t.tab)).toMatchObject({ ...expected, pix: [{ id, cents: 3000 }] })
      expect(await p.spot(role, t.spot)).toMatchObject({ ...expected, pix: [{ id, cents: 3000 }] })
    }
    for (const role of [p.cashier, p.waiter]) {
      const seen = [await p.tab(role, t.tab), await p.spot(role, t.spot)]
      for (const row of seen) {
        expect(row).toMatchObject({ ...expected, pix: null })
        expect(JSON.stringify(row)).not.toContain(id)
      }
    }
    expect(JSON.stringify([await p.tab(p.owner, t.tab), await p.spot(p.owner, t.spot)])).not.toContain('codigo-pix')
  })

  it('cartão e Pix sem número da ordem reservam, mas não há o que cancelar', async () => {
    const p = await staffed()
    const t = await p.table()
    await protectPayments(p.id, 'online')
    const { id } = await charge(t.hash, 'card', 1500)
    await move(id, 'uncertain')
    expect(await p.tab(p.owner, t.tab)).toMatchObject({ reserved: 1500, available: 2500, pixOpen: false, pix: [] })
  })

  it('o entregador vê o reservado da entrega, sem id nem código', async () => {
    const p = await staffed()
    const d = await p.delivery()
    await protectPayments(p.id, 'online')
    const { id } = await server<Started>(sql`select private.start_charge(${d.hash}, 1, 'pix', ${d.order}::uuid, 4000) as r`)
    await move(id, 'waiting_pix', `ORD-${id}`)
    const seen = await p.card(p.courier, d.order)
    expect(seen).toMatchObject({ reserved: 4000, available: 0, pixOpen: true, pix: null })
    expect(JSON.stringify(seen)).not.toContain(id)
    expect(JSON.stringify(seen)).not.toContain('codigo-pix')
    expect(await p.card(p.cashier, d.order)).toMatchObject({ reserved: 4000, pix: null })
    expect(await p.card(p.owner, d.order)).toMatchObject({ reserved: 4000, pix: [{ id, cents: 4000 }] })
  })

  it('outro estabelecimento não lê nada', async () => {
    const [p, other] = [await staffed(), await staffed()]
    const t = await p.table()
    await charge(t.hash)
    expect(await p.as(other.owner, sql`select public.list_tabs(${p.id}) as r`)).toEqual([])
    expect(await p.as(other.owner, sql`select public.pdv_view(${p.id}) as r`)).toBeNull()
    expect(await p.as(other.owner, sql`select public.delivery_board(${p.id}) as r`)).toBeNull()
  })

  it('os campos que já existiam continuam iguais', async () => {
    const p = await staffed()
    const t = await p.table()
    const d = await p.delivery()
    const before = [await p.tab(p.owner, t.tab), await p.spot(p.owner, t.spot), await p.card(p.owner, d.order)].map(without)
    await charge(t.hash)
    await server(sql`select private.start_charge(${d.hash}, 1, 'pix', ${d.order}::uuid, 4000) as r`)
    const after = [await p.tab(p.owner, t.tab), await p.spot(p.owner, t.spot), await p.card(p.owner, d.order)].map(without)
    // Já era assim: com cobrança recente a divisão trava, e com tudo nela o dono pode liberar a mesa.
    expect(after).toEqual([{ ...before[0], locked: true, releasable: true }, before[1], before[2]])
  })

  it('a tela da equipe percebe que uma cobrança apareceu, mudou ou acabou', async () => {
    const p = await staffed()
    const t = await p.table()
    const rev = async (user: string) => (await p.as<{ rev: string }>(user, sql`select public.staff_feed(${p.id}) as r`)).rev
    const users = [p.owner, p.cashier, p.waiter, p.courier]
    const read = () => Promise.all(users.map(rev))
    const start = await read()
    const { id } = await charge(t.hash)
    const open = await read()
    await move(id, 'refused')
    const closed = await read()
    users.forEach((_, i) => {
      expect(open[i]).not.toBe(start[i])
      expect(closed[i]).not.toBe(open[i])
    })
  })
})
