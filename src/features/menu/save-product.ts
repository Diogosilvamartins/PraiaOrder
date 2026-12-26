import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'
import { isImage } from '@/features/image'
import { parsePrice } from '@/features/money'
import { writeResult, type WriteResult } from '@/features/staff-write'

const costs = z.string().max(20_000).transform((text, ctx) => {
  try { return JSON.parse(text) as unknown } catch { ctx.addIssue({ code: 'custom', message: 'json' }); return z.NEVER }
}).pipe(z.array(z.union([
  z.strictObject({ ingredientId: z.uuid(), quantity: z.number().positive().max(100_000) }),
  z.strictObject({ name: z.string().trim().min(1).max(60), cents: z.number().int().min(1).max(1_000_000) }),
])).max(40))

const schema = z.object({
  establishmentId: z.uuid(), id: z.uuid().optional(), categoryId: z.uuid(),
  name: z.string().trim().min(1).max(80), description: z.string().trim().max(300),
  price: z.string().transform(parsePrice).pipe(z.number().int()),
  station: z.enum(['kitchen', 'bar']), asksDoneness: z.literal('on').optional().transform(Boolean),
  /** Só o bar responde; a cozinha sempre prepara. */
  needsPrep: z.enum(['yes', 'no']).optional(),
  costs, cmv: z.coerce.number().int().min(1).max(100),
  /** 'keep' não mexe na foto; 'remove' tira; 'new' troca pela que veio em `image`. */
  photo: z.enum(['keep', 'remove', 'new']),
})

/** Cria ou altera o produto com foto e custos, tudo ou nada. Quem decide se pode é o RLS. */
export async function saveProduct(userId: string, input: Record<string, string>, image: Buffer | null): Promise<WriteResult> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) return 'bad'
  const v = parsed.data
  if (v.photo === 'new' && !(image && isImage(image))) return 'bad'
  const est = v.establishmentId
  const needsPrep = v.station !== 'bar' || v.needsPrep !== 'no'

  return writeResult(() => withUser(userId, async (tx) => {
    const [row] = v.id
      ? await tx.execute(sql`update public.products set category_id = ${v.categoryId}, name = ${v.name}, description = ${v.description},
          price_cents = ${v.price}, station = ${v.station}, asks_doneness = ${v.asksDoneness}, needs_prep = ${needsPrep}
        where id = ${v.id} and establishment_id = ${est} returning id`)
      : await tx.execute(sql`insert into public.products (establishment_id, category_id, name, description, price_cents, station, asks_doneness, needs_prep)
        values (${est}, ${v.categoryId}, ${v.name}, ${v.description}, ${v.price}, ${v.station}, ${v.asksDoneness}, ${needsPrep}) returning id`)
    if (!row) return 'forbidden'

    await tx.execute(sql`delete from public.product_costs where product_id = ${row.id}`)
    await tx.execute(sql`delete from public.product_targets where product_id = ${row.id}`)
    await tx.execute(sql`insert into public.product_targets (product_id, establishment_id, cmv_percent) values (${row.id}, ${est}, ${v.cmv})`)
    for (const [position, line] of v.costs.entries()) {
      await tx.execute('cents' in line
        ? sql`insert into public.product_costs (establishment_id, product_id, name, amount_cents, position) values (${est}, ${row.id}, ${line.name}, ${line.cents}, ${position})`
        : sql`insert into public.product_costs (establishment_id, product_id, ingredient_id, quantity, position) values (${est}, ${row.id}, ${line.ingredientId}, ${line.quantity}, ${position})`)
    }

    if (v.photo !== 'keep') await tx.execute(sql`delete from public.product_images where product_id = ${row.id}`)
    if (v.photo === 'new') {
      await tx.execute(sql`insert into public.product_images (establishment_id, product_id, data)
        values (${est}, ${row.id}, decode(${image!.toString('base64')}, 'base64'))`)
    }
    return 'ok'
  }))
}
