/**
 * Cancelamento de pedido na ordem fixa de travas, pedido e depois comanda (T28, RNF-01, RF-30 e RNF-03 da SPEC
 * pagamentos-duplicados-mercado-pago). As recusas por papel continuam em `pix-cancel.test.ts`.
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import { saveAccount } from '@/features/online-payment/account'
import { asUser, identifyCustomer, member, newEstablishment, protectPayments, root } from './helpers'

const REASON = 'Cliente desistiu antes do preparo'
const tokens = { access_token: 'APP_USR-dono', refresh_token: 'TG-dono', user_id: '9', expires_in: 15_552_000, public_key: 'APP_USR-publica' }
const one = async <T>(query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r as T

type Started = { cents?: number; error?: string }

/** Os 3 caminhos da equipe que tiram um pedido da conta. */
const ways = {
  cancel_order: (order: string) => sql`select public.cancel_order(${order}, ${REASON}) as r`,
  reject_order: (order: string) => sql`select public.reject_order(${order}, ${REASON}) as r`,
  decide_cancel: (order: string) => sql`select public.decide_cancel(${order}, true, ${REASON}) as r`,
}
type Way = keyof typeof ways
const WAYS = Object.keys(ways) as Way[]

type Shop = { id: string; owner: string; product: string; sector: string }

async function shop(level?: 'online'): Promise<Shop> {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = 0 where id = ${id}`
  const owner = await member(id, 'owner')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 2000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  expect(await saveAccount(owner, id, tokens)).toBe('ok')
  if (level) await protectPayments(id, level)
  return { id, owner, product: product.id, sector: sector.id }
}

let tables = 0
/** Mesa nova com 2 pedidos pendentes de R$ 20,00. O primeiro é o que vai ser cancelado. */
async function table(s: Shop, way: Way) {
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label)
    values (${s.id}, ${s.sector}, 'table', ${String(++tables)}) returning qr_token`
  const hash = randomUUID()
  await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
  await identifyCustomer(hash)
  const items = JSON.stringify([{ productId: s.product, quantity: 1, optionIds: [] }])
  for (let i = 0; i < 2; i++) await getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${items}::jsonb, '')`)
  const orders = await root`select o.id, o.tab_id from public.orders o join public.customer_sessions c on c.id = o.session_id
    where c.token_hash = ${hash} order by o.number`
  const order = orders[0].id as string
  if (way === 'decide_cancel') expect(await one(sql`select private.ask_cancel(${hash}, ${order}, 'mistake') as r`)).toBe('ok')
  return { hash, order, tabId: orders[0].tab_id as string }
}

const cancel = async (s: Shop, way: Way, order: string) => (await asUser(s.owner, ways[way](order)))[0].r as string
const charge = (hash: string) => one<Started>(sql`select private.start_charge(${hash}, 1, 'pix', null::uuid, null::integer) as r`)
const receive = async (s: Shop, tab: string) =>
  (await asUser(s.owner, sql`select public.add_payment(${tab}, 'cash', 4000, ${randomUUID()}) as r`))[0].r as string
const money = async (tab: string) => ({ ...(await root`select total, paid, reserved from private.tab_money(${tab})`)[0] })

describe('a comanda é travada depois do pedido', () => {
  let s: Shop
  beforeAll(async () => { s = await shop() })

  it.each(WAYS)('%s espera quem está com a comanda travada', async (way) => {
    const t = await table(s, way)
    let finished = false
    let running: Promise<string> | undefined
    await root.begin(async (tx) => {
      await tx`select 1 from public.tabs where id = ${t.tabId} for update`
      running = cancel(s, way, t.order).finally(() => { finished = true })
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(finished).toBe(false)
    })
    expect(await running).toBe('ok')
    expect(await money(t.tabId)).toEqual({ total: 2000, paid: 0, reserved: 0 })
  })

  it('a trava não muda as respostas de quem não pode nem de pedido já cancelado', async () => {
    const t = await table(s, 'cancel_order')
    const other = await shop()
    for (const way of WAYS) expect(await cancel(other, way, t.order)).toBe('forbidden')
    expect(await cancel(s, 'cancel_order', t.order)).toBe('ok')
    for (const way of WAYS) expect(await cancel(s, way, t.order)).toBe('stale')
  })
})

describe('100 cancelamentos simultâneos, sem deadlock', () => {
  it('contra cobrança online: o Pix sai pelo total de antes ou de depois do cancelamento', async () => {
    const shops = [await shop(), await shop('online')]
    for (let i = 0; i < 100; i++) {
      const s = shops[i % 2]
      const way = WAYS[i % WAYS.length]
      const t = await table(s, way)
      // Alterna quem sai na frente.
      const [cancelled, started] = i % 4 < 2
        ? await Promise.all([cancel(s, way, t.order), charge(t.hash)])
        : (await Promise.all([charge(t.hash), cancel(s, way, t.order)])).reverse() as [string, Started]
      expect(cancelled).toBe('ok')
      expect([2000, 4000]).toContain(started.cents)
      expect(await money(t.tabId)).toEqual({ total: 2000, paid: 0, reserved: started.cents })
    }
  }, 180_000)

  it('contra recebimento: ou entra antes do cancelamento ou é recusado pelo total novo', async () => {
    const s = await shop()
    for (let i = 0; i < 100; i++) {
      const way = WAYS[i % WAYS.length]
      const t = await table(s, way)
      const [cancelled, received] = i % 4 < 2
        ? await Promise.all([cancel(s, way, t.order), receive(s, t.tabId)])
        : (await Promise.all([receive(s, t.tabId), cancel(s, way, t.order)])).reverse()
      expect(cancelled).toBe('ok')
      expect(['closed', 'bad']).toContain(received)
      expect(await money(t.tabId)).toEqual({ total: 2000, paid: received === 'closed' ? 4000 : 0, reserved: 0 })
    }
  }, 180_000)
})
