import 'server-only'
import { sql } from 'drizzle-orm'
import { withUser } from '@/db/with-user'

export async function summary(userId: string, establishmentId: string) {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`
    with today as (
      select total_cents from public.orders where establishment_id = ${establishmentId} and status <> 'cancelled'
        and created_at >= date_trunc('day', now() at time zone 'America/Bahia') at time zone 'America/Bahia')
    select (select count(*)::int from today) as orders,
      (select coalesce(sum(total_cents), 0)::int from today) as total_cents,
      (select count(*)::int from public.products where establishment_id = ${establishmentId} and available) as products,
      (select count(*)::int from public.spots where establishment_id = ${establishmentId} and active) as spots`))
  return row as { orders: number; total_cents: number; products: number; spots: number }
}

export type RecentOrder = { id: string; number: number; spot: string; status: string; cents: number; items: string }

/** Os últimos pedidos, para o Início. O RLS decide quem vê. */
export async function recentOrders(userId: string, establishmentId: string): Promise<RecentOrder[]> {
  return withUser(userId, async (tx) => (await tx.execute(sql`
    select o.id, o.number, o.spot_name as spot, o.status, o.total_cents as cents,
      coalesce((select string_agg(i.quantity || 'x ' || i.product_name, ', ' order by i.product_name, i.id) from public.order_items i where i.order_id = o.id), '') as items
    from public.orders o where o.establishment_id = ${establishmentId} order by o.created_at desc, o.number desc limit 5`)) as unknown as RecentOrder[])
}
