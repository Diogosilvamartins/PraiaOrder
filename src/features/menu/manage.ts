import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'
import { parsePrice } from '@/features/money'
import { staffWrite, type WriteResult } from '@/features/staff-write'
import { parseUnitCost, type CostLine, type Ingredient } from './pricing'

export type Product = {
  id: string; category_id: string; name: string; description: string; price_cents: number
  station: 'kitchen' | 'bar'; available: boolean; asks_doneness: boolean
  image: string | null; cmv: number | null; costs: CostLine[]
  options: { id: string; name: string; price_cents: number }[]
}
export type Category = { id: string; name: string; products: Product[] }

export async function menu(userId: string, establishmentId: string): Promise<Category[]> {
  return withUser(userId, async (tx) => Array.from(await tx.execute(sql`
    select c.id, c.name, coalesce((select jsonb_agg(to_jsonb(p) || jsonb_build_object('options',
        coalesce((select jsonb_agg(to_jsonb(o) order by o.name) from public.product_options o where o.product_id = p.id), '[]'::jsonb),
        'image', (select i.id from public.product_images i where i.product_id = p.id),
        'cmv', (select t.cmv_percent from public.product_targets t where t.product_id = p.id),
        'costs', coalesce((select jsonb_agg(case when x.ingredient_id is null then jsonb_build_object('name', x.name, 'cents', x.amount_cents)
            else jsonb_build_object('ingredientId', x.ingredient_id, 'quantity', x.quantity) end order by x.position)
          from public.product_costs x where x.product_id = p.id), '[]'::jsonb))
      order by p.name) from public.products p where p.category_id = c.id), '[]'::jsonb) as products
    from public.categories c where c.establishment_id = ${establishmentId} order by c.created_at`)) as unknown as Category[])
}

export async function ingredients(userId: string, establishmentId: string): Promise<Ingredient[]> {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`
    select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'unit', i.unit, 'cost_cents', i.cost_cents) order by lower(i.name)), '[]'::jsonb) as list
    from public.ingredients i where i.establishment_id = ${establishmentId}`))
  return row.list as Ingredient[]
}

const name = (max: number) => z.string().trim().min(1).max(max)
const price = z.string().transform(parsePrice).pipe(z.number().int())
const ingredient = z.object({ name: name(80), unit: z.enum(['kg', 'g', 'l', 'ml', 'un']), cost: z.string().transform(parseUnitCost).pipe(z.number()) })

/** Um formulário da tela de cardápio. `intent` diz qual. */
export async function changeMenu(userId: string, input: Record<string, string>): Promise<WriteResult | 'in_use'> {
  const est = z.uuid().safeParse(input.establishmentId)
  const id = z.uuid().safeParse(input.id)
  if (!est.success) return 'bad'
  const where = () => sql`id = ${id.data!} and establishment_id = ${est.data}`

  switch (input.intent) {
    case 'add-category': {
      const value = name(60).safeParse(input.name)
      return value.success
        ? staffWrite(userId, sql`insert into public.categories (establishment_id, name) values (${est.data}, ${value.data})`)
        : 'bad'
    }
    case 'add-ingredient': {
      const v = ingredient.safeParse(input)
      return v.success
        ? staffWrite(userId, sql`insert into public.ingredients (establishment_id, name, unit, cost_cents) values (${est.data}, ${v.data.name}, ${v.data.unit}, ${v.data.cost})`)
        : 'bad'
    }
    case 'update-ingredient': {
      const v = ingredient.safeParse(input)
      return v.success && id.success
        ? staffWrite(userId, sql`update public.ingredients set name = ${v.data.name}, unit = ${v.data.unit}, cost_cents = ${v.data.cost} where ${where()}`)
        : 'bad'
    }
    case 'delete-ingredient': {
      if (!id.success) return 'bad'
      const result = await staffWrite(userId, sql`delete from public.ingredients where ${where()} and not exists (select 1 from public.product_costs c where c.ingredient_id = ${id.data})`)
      return result === 'forbidden' ? 'in_use' : result
    }
    case 'toggle-product':
      return id.success ? staffWrite(userId, sql`update public.products set available = not available where ${where()}`) : 'bad'
    case 'add-option': {
      const v = z.object({ name: name(60), price }).safeParse(input)
      return v.success && id.success
        ? staffWrite(userId, sql`insert into public.product_options (establishment_id, product_id, name, price_cents)
            values (${est.data}, ${id.data}, ${v.data.name}, ${v.data.price})`)
        : 'bad'
    }
    case 'delete-option':
      return id.success ? staffWrite(userId, sql`delete from public.product_options where ${where()}`) : 'bad'
    case 'delete-product':
      return id.success ? staffWrite(userId, sql`delete from public.products where ${where()}`) : 'bad'
    case 'delete-category':
      return id.success ? staffWrite(userId, sql`delete from public.categories where ${where()}`) : 'bad'
    default:
      return 'bad'
  }
}
