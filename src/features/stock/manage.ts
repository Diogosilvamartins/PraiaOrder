import 'server-only'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'
import { isDay } from '@/features/day'
import { parseUnitCost } from '@/features/menu/pricing'
import { parseCash } from '@/features/money'
import { staffWrite, writeResult, type WriteResult } from '@/features/staff-write'
import { parseAmount, unitCost, type StockItem } from './level'

/** `key` marca o próximo lançamento desta tela: tocar duas vezes não lança duas. */
export async function stock(userId: string, establishmentId: string): Promise<{ items: StockItem[]; key: string }> {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`
    select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'unit', i.unit, 'cost_cents', i.cost_cents,
      'stock', i.stock, 'min', i.min_stock, 'expires', i.expires_on,
      'used', exists (select 1 from public.product_costs c where c.ingredient_id = i.id),
      'moves', (select coalesce(jsonb_agg(to_jsonb(m)), '[]'::jsonb) from (
        select x.kind, x.quantity, to_char(x.created_at at time zone 'America/Bahia', 'DD/MM HH24:MI') as time,
          (select o.number from public.orders o where o.id = x.order_id) as order,
          (select f.username from public.profiles f where f.user_id = x.created_by) as by
        from public.stock_moves x where x.ingredient_id = i.id order by x.created_at desc, x.id limit 8) m)
      ) order by lower(i.name)), '[]'::jsonb) as items
    from public.ingredients i where i.establishment_id = ${establishmentId}`))
  return { items: row.items as StockItem[], key: randomUUID() }
}

export type LowItem = Pick<StockItem, 'id' | 'name' | 'unit'> & { stock: number }
export async function lowStock(userId: string, establishmentId: string): Promise<LowItem[]> {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`
    select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'unit', i.unit, 'stock', i.stock) order by lower(i.name)), '[]'::jsonb) as list
    from public.ingredients i where i.establishment_id = ${establishmentId} and i.stock <= i.min_stock`))
  return row.list as LowItem[]
}

const amount = z.string().transform(parseAmount).pipe(z.number())
const optional = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === undefined || String(v).trim() === '' ? null : v), schema.nullable())
const item = z.object({
  name: z.string().trim().min(1).max(80), unit: z.enum(['kg', 'g', 'l', 'ml', 'un']),
  cost: z.string().transform(parseUnitCost).pipe(z.number()), min: optional(amount), expires: optional(z.string().refine(isDay)), stock: optional(amount),
})
const move = z.object({
  id: z.uuid(), key: z.uuid(), amount, paid: optional(z.string().transform(parseCash).pipe(z.number())), expires: optional(z.string().refine(isDay)),
})

/** Um formulário da tela Estoque. `intent` diz qual. */
export async function changeStock(userId: string, input: Record<string, string>): Promise<WriteResult | 'in_use'> {
  const est = z.uuid().safeParse(input.establishmentId)
  const id = z.uuid().safeParse(input.id)
  if (!est.success) return 'bad'

  switch (input.intent) {
    case 'add': {
      const v = item.safeParse(input)
      const key = z.uuid().safeParse(input.key)
      if (!v.success || !key.success) return 'bad'
      return writeResult(() => withUser<WriteResult>(userId, async (tx) => {
        const [row] = await tx.execute(sql`insert into public.ingredients (establishment_id, name, unit, cost_cents, min_stock, expires_on)
          values (${est.data}, ${v.data.name}, ${v.data.unit}, ${v.data.cost}, ${v.data.min ?? 0}, ${v.data.expires}) returning id`)
        if (v.data.stock !== null) await tx.execute(sql`select public.move_stock(${row.id}, 'count', ${v.data.stock}, ${key.data})`)
        return 'ok'
      }))
    }
    case 'update': {
      const v = item.safeParse(input)
      return v.success && id.success
        ? staffWrite(userId, sql`update public.ingredients set name = ${v.data.name}, unit = ${v.data.unit}, cost_cents = ${v.data.cost},
            min_stock = ${v.data.min ?? 0}, expires_on = ${v.data.expires} where id = ${id.data} and establishment_id = ${est.data}`)
        : 'bad'
    }
    case 'delete': {
      if (!id.success) return 'bad'
      const result = await staffWrite(userId, sql`delete from public.ingredients i where i.id = ${id.data} and i.establishment_id = ${est.data}
        and not exists (select 1 from public.product_costs c where c.ingredient_id = i.id)`)
      return result === 'forbidden' ? 'in_use' : result
    }
    case 'purchase':
    case 'loss':
    case 'count': {
      const v = move.safeParse(input)
      if (!v.success) return 'bad'
      const cost = input.intent === 'purchase' ? unitCost(v.data.paid, v.data.amount) : null
      return writeResult(() => withUser<WriteResult>(userId, async (tx) => {
        const [row] = await tx.execute(sql`select public.move_stock(${v.data.id}, ${input.intent}, ${v.data.amount}, ${v.data.key}, ${cost}) as r`)
        if (row.r === 'ok' && input.intent === 'purchase' && v.data.expires) await tx.execute(sql`update public.ingredients set expires_on = ${v.data.expires} where id = ${v.data.id}`)
        return row.r as WriteResult
      }))
    }
    default:
      return 'bad'
  }
}
