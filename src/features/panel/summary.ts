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
