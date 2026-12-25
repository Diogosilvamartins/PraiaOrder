import 'server-only'
import { sql } from 'drizzle-orm'
import { withUser } from '@/db/with-user'

export type StaffOrder = {
  id: string; number: number; spot_name: string; status: string; total_cents: number; note: string; time: string
  items: { id: string; product_name: string; quantity: number; options: { name: string }[] }[]
}

export async function recentOrders(userId: string, establishmentId: string): Promise<StaffOrder[]> {
  return withUser(userId, async (tx) => Array.from(await tx.execute(sql`
    select o.id, o.number, o.spot_name, o.status, o.total_cents, o.note,
      to_char(o.created_at at time zone 'America/Bahia', 'DD/MM HH24:MI') as time,
      (select jsonb_agg(to_jsonb(i) order by i.product_name) from public.order_items i where i.order_id = o.id) as items
    from public.orders o where o.establishment_id = ${establishmentId}
    order by o.created_at desc limit 50`)) as unknown as StaffOrder[])
}
