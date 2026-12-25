import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import type { BoardOrder } from '@/features/orders/board'
import { affected, asUser, errorCode, identifyCustomer, member, newEstablishment, root } from './helpers'

type Place = Awaited<ReturnType<typeof makePlace>>

async function makePlace() {
  const id = await newEstablishment()
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'Bebidas') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents, station)
    values (${id}, ${category.id}, 'Água de coco', 800, 'bar') returning id`
  const [option] = await root`insert into public.product_options (establishment_id, product_id, name, price_cents)
    values (${id}, ${product.id}, 'Gelo', 100) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label)
    values (${id}, ${sector.id}, 'table', '12') returning id, qr_token`
  return { id, category: category.id as string, product: product.id as string, option: option.id as string,
    sector: sector.id as string, spot: spot.id as string, qr: spot.qr_token as string }
}

// O cliente usa a conexão da aplicação sem assumir usuário, como no app.
const call = async (query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r
const open = async (qr: string) => {
  const hash = randomUUID()
  const ok = await call(sql`select private.open_customer_session(${qr}, ${hash}, ${null}) as r`)
  if (ok === 'new') await identifyCustomer(hash)
  return ok === 'new' ? hash : null
}
const view = async (hash: string) => (await call(sql`select private.customer_view(${hash}) as r`)) as
  { spot: string; menu: { products: { id: string }[] }[]; orders: { number: number; totalCents: number }[] } | null
const order = async (hash: string, items: unknown, key: string = randomUUID()) =>
  (await call(sql`select private.place_order(${hash}, ${key}::uuid, ${JSON.stringify(items)}::jsonb, '') as r`)) as
  { number?: number; error?: string }

let a: Place
let b: Place
beforeAll(async () => { a = await makePlace(); b = await makePlace() })

describe('cardápio e locais: permissões', () => {
  it('dono e gerente alteram; garçom só lê; outro estabelecimento não vê nada', async () => {
    const owner = await member(a.id, 'owner')
    const manager = await member(a.id, 'manager')
    const waiter = await member(a.id, 'waiter')
    const outsider = await member(b.id, 'owner')
    const rename = sql`update public.products set price_cents = 900 where id = ${a.product}`
    expect(await affected(waiter, rename)).toBe(0)
    expect(await affected(outsider, rename)).toBe(0)
    expect(await affected(manager, rename)).toBe(1)
    expect(await affected(owner, sql`update public.products set price_cents = 800 where id = ${a.product}`)).toBe(1)
    for (const t of ['categories', 'products', 'product_options', 'sectors', 'spots', 'orders', 'order_items']) {
      expect(await asUser(outsider, sql`select * from public.${sql.identifier(t)} where establishment_id = ${a.id}`)).toEqual([])
    }
    expect(await errorCode(asUser(outsider, sql`insert into public.categories (establishment_id, name) values (${a.id}, 'x')`))).toBe('42501')
    expect(await errorCode(asUser(waiter, sql`insert into public.sectors (establishment_id, name) values (${a.id}, 'x')`))).toBe('42501')
    const [audit] = await root`select count(*)::int as n from public.audit_log where establishment_id = ${a.id} and action = 'product.price'`
    expect(audit.n).toBe(2)
  })
  it('não dá para pendurar produto na categoria de outro estabelecimento', async () => {
    const owner = await member(a.id, 'owner')
    expect(await errorCode(asUser(owner, sql`insert into public.products (establishment_id, category_id, name, price_cents)
      values (${a.id}, ${b.category}, 'x', 1)`))).toBe('23503')
  })
  it('o cliente não lê tabela nenhuma direto e a equipe não chama as funções do cliente', async () => {
    for (const t of ['products', 'spots', 'customer_sessions', 'orders']) {
      expect(await errorCode(getDb().execute(sql`select * from public.${sql.identifier(t)}`))).toBe('42501')
    }
    const owner = await member(a.id, 'owner')
    expect(await errorCode(asUser(owner, sql`select private.customer_view('x')`))).toBe('42501')
    expect(await errorCode(asUser(owner, sql`insert into public.orders (establishment_id, idempotency_key, number, spot_name, total_cents)
      values (${a.id}, ${randomUUID()}, 1, 'x', 0)`))).toBe('42501')
  })
})

describe('sessão do cliente', () => {
  it('abre pelo QR e mostra só o cardápio daquele estabelecimento', async () => {
    const hash = (await open(a.qr))!
    const seen = (await view(hash))!
    expect(seen.spot).toBe('Mesa 12 (Areia)')
    expect(seen.menu.flatMap((c) => c.products.map((p) => p.id))).toEqual([a.product])
    expect(await open('nao-existe')).toBeNull()
    expect(await view('hash-inventado')).toBeNull()
  })
  it('ler o mesmo QR de novo mantém a sessão', async () => {
    const hash = (await open(a.qr))!
    const again = async (qr: string) => call(sql`select private.open_customer_session(${qr}, ${randomUUID()}, ${hash}) as r`)
    expect(await again(a.qr)).toBe('kept')
    expect(await again(b.qr)).toBe('new')
  })
  it('trocar o QR derruba o impresso antigo e quem entrou por ele; garçom não troca', async () => {
    const c = await makePlace()
    const hash = (await open(c.qr))!
    const waiter = await member(c.id, 'waiter')
    const owner = await member(c.id, 'owner')
    const outsider = await member(b.id, 'owner')
    const rotate = sql`select public.rotate_spot_qr(${c.spot}) as r`
    expect((await asUser(waiter, rotate))[0].r).toBe(false)
    expect((await asUser(outsider, rotate))[0].r).toBe(false)
    expect((await asUser(owner, rotate))[0].r).toBe(true)
    expect(await view(hash)).toBeNull()
    expect(await open(c.qr)).toBeNull()
  })
  it('suspender o estabelecimento ou desativar o local encerra a sessão', async () => {
    const c = await makePlace()
    const hash = (await open(c.qr))!
    await root`update public.spots set active = false where id = ${c.spot}`
    expect(await view(hash)).toBeNull()
    await root`update public.spots set active = true where id = ${c.spot}`
    await root`update public.establishments set status = 'suspended' where id = ${c.id}`
    expect(await order(hash, [{ productId: c.product, quantity: 1, optionIds: [] }])).toEqual({ error: 'session' })
  })
  it('limita sessões novas por local', async () => {
    const c = await makePlace()
    for (let i = 0; i < 60; i++) expect(await open(c.qr)).not.toBeNull()
    expect(await call(sql`select private.open_customer_session(${c.qr}, ${randomUUID()}, ${null}) as r`)).toBe('busy')
  })
})

describe('nome e WhatsApp', () => {
  it('sem os dois o banco recusa o pedido; o número só aparece para quem fala com o cliente', async () => {
    const c = await makePlace()
    const hash = randomUUID()
    await call(sql`select private.open_customer_session(${c.qr}, ${hash}, ${null}) as r`)
    const items = [{ productId: c.product, quantity: 1, optionIds: [] }]
    expect(await order(hash, items)).toEqual({ error: 'identify' })
    expect(await errorCode(getDb().execute(sql`select private.identify_customer(${hash}, 'Ana', '(73) 9')`))).toBe('23514')
    expect(await call(sql`select private.identify_customer(${randomUUID()}, 'Ana', '5573999990000') as r`)).toBe('session')
    await identifyCustomer(hash)
    expect(await order(hash, items)).toEqual({ number: 1 })
    const seen = async (role: 'waiter' | 'kitchen') =>
      ((await asUser(await member(c.id, role), sql`select public.order_board(${c.id}) as r`))[0].r as BoardOrder[]).map((o) => [o.customer, o.whatsapp])
    expect(await seen('waiter')).toEqual([['Ana', '5573999990000']])
    expect(await seen('kitchen')).toEqual([['Ana', null]])
  })
})

describe('pedido', () => {
  it('calcula o preço no banco e repetir o envio devolve o mesmo pedido, mesmo em paralelo', async () => {
    const c = await makePlace()
    const hash = (await open(c.qr))!
    const items = [{ productId: c.product, quantity: 2, optionIds: [c.option], priceCents: 1 }]
    const key = randomUUID()
    const results = await Promise.all([order(hash, items, key), order(hash, items, key), order(hash, items, key)])
    expect(results).toEqual([{ number: 1 }, { number: 1 }, { number: 1 }])
    expect((await view(hash))!.orders).toMatchObject([{ number: 1, totalCents: 1800 }])
  })
  it('recusa item de outro estabelecimento, indisponível ou malformado sem deixar pedido pela metade', async () => {
    const c = await makePlace()
    const hash = (await open(c.qr))!
    const good = { productId: c.product, quantity: 1, optionIds: [] }
    for (const bad of [
      { productId: b.product, quantity: 1, optionIds: [] },
      { ...good, optionIds: [b.option] },
      { ...good, quantity: 0 },
      { ...good, quantity: 21 },
    ]) expect(await order(hash, [good, bad])).toEqual({ error: 'unavailable_item' })
    for (const bad of [[], 'x', [{ ...good, productId: 'x' }], Array(31).fill(good)]) {
      expect(await order(hash, bad)).toEqual({ error: 'invalid' })
    }
    await root`update public.products set available = false where id = ${c.product}`
    expect(await order(hash, [good])).toEqual({ error: 'unavailable_item' })
    const [left] = await root`select count(*)::int as n from public.orders where establishment_id = ${c.id}`
    expect(left.n).toBe(0)
  })
  it('limita a cinco pedidos em cinco minutos e um cliente não vê o pedido do outro', async () => {
    const c = await makePlace()
    const hash = (await open(c.qr))!
    const items = [{ productId: c.product, quantity: 1, optionIds: [] }]
    for (let i = 1; i <= 5; i++) expect(await order(hash, items)).toEqual({ number: i })
    expect(await order(hash, items)).toEqual({ error: 'too_many' })
    expect((await view((await open(c.qr))!))!.orders).toEqual([])
  })
  it('limita os pedidos do local mesmo com várias sessões', async () => {
    const c = await makePlace()
    const items = [{ productId: c.product, quantity: 1, optionIds: [] }]
    const hashes = [(await open(c.qr))!, (await open(c.qr))!, (await open(c.qr))!]
    for (let i = 0; i < 10; i++) expect(await order(hashes[i % 2], items)).toHaveProperty('number')
    expect(await order(hashes[2], items)).toEqual({ error: 'too_many' })
  })
})
