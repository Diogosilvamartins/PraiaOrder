import 'server-only'
import { sql } from 'drizzle-orm'
import { cache } from 'react'
import { getDb } from '@/db/client'
import type { CustomerView } from '@/features/customer/session'
import type { About } from '@/features/profile/about'
import type { DayHours, NextOpening } from '@/features/settings/hours'

export type Storefront = { code: string; about: About; delivery: boolean; open: boolean; opens: NextOpening | null; hours: DayHours[]; menu: CustomerView['menu'] }

/** null quando o endereço não existe ou o estabelecimento está suspenso. */
export const storefront = cache(async (slug: string): Promise<Storefront | null> => {
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return null
  const [row] = await getDb().execute(sql`select private.storefront(${slug}) as r`)
  return row.r as Storefront | null
})
