import 'server-only'
import { sql } from 'drizzle-orm'
import { withUser } from '@/db/with-user'

export type Station = 'kitchen' | 'bar'
export type Progress = 'queued' | 'preparing' | 'ready' | 'delivered'
export type StaffOrder = {
  id: string; number: number; spot_name: string; status: string; total_cents: number; note: string; time: string
  auto_at: string | null
  items: { id: string; product_name: string; quantity: number; station: Station; progress: Progress; options: { name: string }[] }[]
}

const columns = sql`o.id, o.number, o.spot_name, o.status, o.total_cents, o.note,
  to_char(o.created_at at time zone 'America/Bahia', 'DD/MM HH24:MI') as time,
  (select to_char((o.created_at + make_interval(mins => e.auto_approve_minutes)) at time zone 'America/Bahia', 'HH24:MI')
    from public.establishments e where e.id = o.establishment_id and e.auto_approve_enabled and o.status = 'pending') as auto_at,
  (select jsonb_agg(to_jsonb(i) order by i.product_name) from public.order_items i where i.order_id = o.id) as items`

export async function recentOrders(userId: string, establishmentId: string): Promise<StaffOrder[]> {
  return withUser(userId, async (tx) => Array.from(await tx.execute(sql`
    select ${columns} from public.orders o where o.establishment_id = ${establishmentId}
    order by o.created_at desc limit 50`)) as unknown as StaffOrder[])
}

/** Aprovados com item desta estação ainda por fazer, do mais antigo para o mais novo. */
export async function stationQueue(userId: string, establishmentId: string, station: Station): Promise<StaffOrder[]> {
  return withUser(userId, async (tx) => Array.from(await tx.execute(sql`
    select ${columns} from public.orders o
    where o.establishment_id = ${establishmentId} and o.status in ('approved', 'preparing', 'ready')
      and exists (select 1 from public.order_items i where i.order_id = o.id and i.station = ${station} and i.progress in ('queued', 'preparing'))
    order by o.approved_at, o.number limit 60`)) as unknown as StaffOrder[])
}
