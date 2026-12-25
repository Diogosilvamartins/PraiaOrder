import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'
import { parsePrice } from '@/features/money'
import { staffWrite, type WriteResult } from '@/features/staff-write'

export type Product = {
  id: string; category_id: string; name: string; description: string; price_cents: number
  station: 'kitchen' | 'bar'; available: boolean; asks_doneness: boolean
  options: { id: string; name: string; price_cents: number }[]
}
export type Category = { id: string; name: string; products: Product[] }

export async function menu(userId: string, establishmentId: string): Promise<Category[]> {
  return withUser(userId, async (tx) => Array.from(await tx.execute(sql`
    select c.id, c.name, coalesce((select jsonb_agg(to_jsonb(p) || jsonb_build_object('options',
        coalesce((select jsonb_agg(to_jsonb(o) order by o.name) from public.product_options o where o.product_id = p.id), '[]'::jsonb))
      order by p.name) from public.products p where p.category_id = c.id), '[]'::jsonb) as products
    from public.categories c where c.establishment_id = ${establishmentId} order by c.created_at`)) as unknown as Category[])
}

const name = (max: number) => z.string().trim().min(1).max(max)
const price = z.string().transform(parsePrice).pipe(z.number().int())
const asksDoneness = z.literal('on').optional().transform(Boolean)
const product = z.object({
  categoryId: z.uuid(), name: name(80), description: z.string().trim().max(300),
  price, station: z.enum(['kitchen', 'bar']), asksDoneness,
})

/** Um formulário da tela de cardápio. `intent` diz qual. */
export async function changeMenu(userId: string, input: Record<string, string>): Promise<WriteResult> {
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
    case 'add-product': {
      const v = product.safeParse(input)
      return v.success
        ? staffWrite(userId, sql`insert into public.products (establishment_id, category_id, name, description, price_cents, station, asks_doneness)
            values (${est.data}, ${v.data.categoryId}, ${v.data.name}, ${v.data.description}, ${v.data.price}, ${v.data.station}, ${v.data.asksDoneness})`)
        : 'bad'
    }
    case 'update-product': {
      const v = z.object({ name: name(80), price, asksDoneness }).safeParse(input)
      return v.success && id.success
        ? staffWrite(userId, sql`update public.products set name = ${v.data.name}, price_cents = ${v.data.price}, asks_doneness = ${v.data.asksDoneness} where ${where()}`)
        : 'bad'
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
