import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'
import { parsePrice } from '@/features/money'
import { staffWrite, type WriteResult } from '@/features/staff-write'
import { isEmoji } from './emoji'
import type { CostLine, Ingredient } from './pricing'

export type Product = {
  id: string; category_id: string; name: string; description: string; price_cents: number
  station: 'kitchen' | 'bar'; available: boolean; asks_doneness: boolean; needs_prep: boolean
  image: string | null; cmv: number | null; costs: CostLine[]
  options: { id: string; name: string; price_cents: number }[]
}
export type Category = { id: string; name: string; emoji: string; active: boolean; station: Product['station']; products: Product[] }

export async function menu(userId: string, establishmentId: string): Promise<Category[]> {
  return withUser(userId, async (tx) => Array.from(await tx.execute(sql`
    select c.id, c.name, c.emoji, c.active, c.station, coalesce((select jsonb_agg(to_jsonb(p) || jsonb_build_object('options',
        coalesce((select jsonb_agg(to_jsonb(o) order by o.name) from public.product_options o where o.product_id = p.id), '[]'::jsonb),
        'image', (select i.id from public.product_images i where i.product_id = p.id),
        'cmv', (select t.cmv_percent from public.product_targets t where t.product_id = p.id),
        'costs', coalesce((select jsonb_agg(case when x.ingredient_id is null then jsonb_build_object('name', x.name, 'cents', x.amount_cents)
            else jsonb_build_object('ingredientId', x.ingredient_id, 'quantity', x.quantity) end order by x.position)
          from public.product_costs x where x.product_id = p.id), '[]'::jsonb))
      order by p.name) from public.products p where p.category_id = c.id), '[]'::jsonb) as products
    from public.categories c where c.establishment_id = ${establishmentId} order by c.position, c.created_at, c.id`)) as unknown as Category[])
}

export async function ingredients(userId: string, establishmentId: string): Promise<Ingredient[]> {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`
    select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'unit', i.unit, 'cost_cents', i.cost_cents) order by lower(i.name)), '[]'::jsonb) as list
    from public.ingredients i where i.establishment_id = ${establishmentId}`))
  return row.list as Ingredient[]
}

const name = (max: number) => z.string().trim().min(1).max(max)
const price = z.string().transform(parsePrice).pipe(z.number().int())

const category = z.object({ name: name(60), emoji: z.string().default('').refine(isEmoji), station: z.enum(['kitchen', 'bar']).default('kitchen') })

/** Um formulário da tela de cardápio. `intent` diz qual. */
export async function changeMenu(userId: string, input: Record<string, string>): Promise<WriteResult> {
  const est = z.uuid().safeParse(input.establishmentId)
  const id = z.uuid().safeParse(input.id)
  if (!est.success) return 'bad'
  const where = () => sql`id = ${id.data!} and establishment_id = ${est.data}`

  switch (input.intent) {
    case 'add-category':
    case 'update-category': {
      const v = category.safeParse(input)
      if (!v.success) return 'bad'
      if (input.intent === 'add-category') {
        return staffWrite(userId, sql`insert into public.categories (establishment_id, name, emoji, station)
          values (${est.data}, ${v.data.name}, ${v.data.emoji}, ${v.data.station})`)
      }
      return id.success ? staffWrite(userId, sql`update public.categories set name = ${v.data.name}, emoji = ${v.data.emoji}, station = ${v.data.station} where ${where()}`) : 'bad'
    }
    case 'toggle-category':
      return id.success ? staffWrite(userId, sql`update public.categories set active = not active where ${where()}`) : 'bad'
    case 'category-up':
    case 'category-down': {
      if (!id.success) return 'bad'
      const step = input.intent === 'category-up' ? -1 : 1
      // Troca com a vizinha e numera todas de novo. Na ponta não há com quem trocar.
      return staffWrite(userId, sql`
        with listed as (select c.id, row_number() over (order by c.position, c.created_at, c.id) as n from public.categories c where c.establishment_id = ${est.data}),
          me as (select n from listed where id = ${id.data})
        update public.categories c set position = case when l.n = me.n then me.n + ${step}::int when l.n = me.n + ${step}::int then me.n else l.n end
        from listed l, me where c.id = l.id and exists (select 1 from listed x where x.n = me.n + ${step}::int)`)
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
