import 'server-only'
import { sql } from 'drizzle-orm'
import { withUser } from '@/db/with-user'
import type { Report } from './types'

/** null para quem não é dono nem gerente. */
export async function salesReport(userId: string, establishmentId: string, from: string, to: string): Promise<Report | null> {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`select public.sales_report(${establishmentId}, ${from}::date, ${to}::date) as r`))
  return row.r as Report | null
}
