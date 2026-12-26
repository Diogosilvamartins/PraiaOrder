import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { readImage } from '@/features/image'
import { changeMenu, ingredients, menu } from '@/features/menu/manage'
import { saveProduct } from '@/features/menu/save-product'
import { changeStock } from '@/features/stock/manage'
import { affected, asUser, errorCode, member, newEstablishment, root } from './helpers'

const JPEG = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(200, 1)])

async function kitchen() {
  const est = await newEstablishment()
  const [category] = await root`insert into public.categories (establishment_id, name) values (${est}, 'Peixes') returning id`
  const [owner, manager, waiter] = await Promise.all((['owner', 'manager', 'waiter'] as const).map((r) => member(est, r)))
  const change = (user: string, input: Record<string, string>) =>
    (['add', 'update', 'delete'].includes(input.intent) ? changeStock : changeMenu)(user, { establishmentId: est, key: randomUUID(), ...input })
  const save = (user: string, over: Record<string, string> = {}, image: Buffer | null = null) => saveProduct(user, {
    establishmentId: est, categoryId: category.id, name: 'Isca', description: 'Boa', price: '40,00', station: 'kitchen', costs: '[]', cmv: '30', photo: 'keep', ...over,
  }, image)
  const product = async (user = owner) => (await menu(user, est))[0].products[0]
  return { est, owner, manager, waiter, change, save, product }
}

describe('produto, foto e custos', () => {
  it('dono e gerente salvam produto, foto e custos de uma vez', async () => {
    const k = await kitchen()
    expect(await k.change(k.manager, { intent: 'add', name: 'Peixe', unit: 'kg', cost: '40,00' })).toBe('ok')
    expect(await k.change(k.owner, { intent: 'add', name: ' peixe ', unit: 'g', cost: '1' })).toBe('duplicate')
    const [fish] = await ingredients(k.owner, k.est)
    const costs = JSON.stringify([{ ingredientId: fish.id, quantity: 0.4 }, { name: 'Embalagem', cents: 150 }])
    expect(await k.save(k.manager, { costs, photo: 'new' }, JPEG)).toBe('ok')
    const saved = await k.product()
    expect(saved).toMatchObject({ name: 'Isca', price_cents: 4000, cmv: 30, costs: JSON.parse(costs) })
    expect((await readImage(saved.image!))!.equals(JPEG)).toBe(true)

    // Editar sem mexer na foto mantém; trocar muda o endereço; tirar apaga.
    expect(await k.save(k.owner, { id: saved.id, name: 'Isca grande', price: '50', cmv: '25', station: 'bar' })).toBe('ok')
    expect(await k.product()).toMatchObject({ name: 'Isca grande', price_cents: 5000, cmv: 25, station: 'bar', costs: [], image: saved.image })
    expect(await k.save(k.owner, { id: saved.id, photo: 'new' }, JPEG)).toBe('ok')
    expect((await k.product()).image).not.toBe(saved.image)
    expect(await readImage(saved.image!)).toBeNull()
    expect(await k.save(k.owner, { id: saved.id, photo: 'remove' })).toBe('ok')
    expect((await k.product()).image).toBeNull()
  })

  it('custo inválido ou de outro lugar não deixa produto pela metade', async () => {
    const k = await kitchen(), other = await kitchen()
    await other.change(other.owner, { intent: 'add', name: 'Sal', unit: 'g', cost: '0,0045' })
    const [salt] = await ingredients(other.owner, other.est)
    expect(salt.cost_cents).toBe(0.45)
    expect(await k.save(k.owner, { costs: JSON.stringify([{ ingredientId: salt.id, quantity: 1 }]) })).toBe('forbidden')
    for (const costs of ['x', '{}', '[{"name":"","cents":1}]', '[{"name":"a","cents":-1}]', '[{"name":"a","cents":1,"quantity":2}]']) expect(await k.save(k.owner, { costs })).toBe('bad')
    expect(await k.save(k.owner, { photo: 'new' }, Buffer.from('<svg/>'))).toBe('bad')
    expect(await k.save(k.owner, { photo: 'new' }, null)).toBe('bad')
    expect(await k.save(k.owner, { cmv: '0' })).toBe('bad')
    const [{ n }] = await root`select count(*)::int as n from public.products where establishment_id = ${k.est}`
    expect(n).toBe(0)
  })

  it('insumo em uso não some; mudar o preço vale para todos os pratos', async () => {
    const k = await kitchen()
    await k.change(k.owner, { intent: 'add', name: 'Peixe', unit: 'kg', cost: '40' })
    const [fish] = await ingredients(k.owner, k.est)
    await k.save(k.owner, { costs: JSON.stringify([{ ingredientId: fish.id, quantity: 1 }]) })
    expect(await k.change(k.owner, { intent: 'delete', id: fish.id })).toBe('in_use')
    expect(await k.change(k.owner, { intent: 'update', id: fish.id, name: 'Peixe', unit: 'kg', cost: '48,50' })).toBe('ok')
    expect((await ingredients(k.owner, k.est))[0].cost_cents).toBe(4850)
    const { id } = await k.product()
    // Excluir o produto leva os custos dele e solta o insumo.
    expect(await k.change(k.owner, { intent: 'delete-product', id })).toBe('ok')
    expect(await k.change(k.owner, { intent: 'delete', id: fish.id })).toBe('ok')
  })

  it('o resto da equipe não vê custo nem muda produto ou foto', async () => {
    const k = await kitchen(), other = await kitchen()
    await k.change(k.owner, { intent: 'add', name: 'Peixe', unit: 'kg', cost: '40' })
    await k.save(k.owner, { costs: '[{"name":"Embalagem","cents":150}]', photo: 'new' }, JPEG)
    const { id } = await k.product()
    for (const user of [k.waiter, other.owner]) {
      expect(await ingredients(user, k.est)).toEqual([])
      for (const table of ['ingredients', 'product_costs', 'product_targets']) expect(await asUser(user, sql`select 1 from public.${sql.identifier(table)} where establishment_id = ${k.est}`)).toEqual([])
      expect(await k.save(user, { id, name: 'Outro' })).toBe('forbidden')
      expect(await k.save(user)).toBe('forbidden')
      expect(await k.change(user, { intent: 'add', name: 'x', unit: 'kg', cost: '1' })).toBe('forbidden')
      expect(await affected(user, sql`delete from public.product_images where product_id = ${id}`)).toBe(0)
    }
    expect(await k.product(k.waiter)).toMatchObject({ costs: [], cmv: null })
    // Os bytes só saem pela função.
    expect(await errorCode(asUser(k.owner, sql`select data from public.product_images`))).toBe('42501')
    expect(await readImage(randomUUID())).toBeNull()
  })
})
