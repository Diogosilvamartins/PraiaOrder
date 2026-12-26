import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'
import { partyInput } from '@/features/queue/input'
import type { Entry, FloorSector } from './types'

export async function floorMap(userId: string, establishmentId: string): Promise<FloorSector[]> {
  return withUser(userId, async (tx) => (await tx.execute(sql`select public.floor_map(${establishmentId}) as r`))[0].r as FloorSector[])
}

/** Quem pode cuidar de uma mesa. Vazio para quem não escolhe. */
export async function floorWaiters(userId: string, establishmentId: string): Promise<{ id: string; name: string }[]> {
  return withUser(userId, async (tx) => (await tx.execute(sql`select public.floor_waiters(${establishmentId}) as r`))[0].r as { id: string; name: string }[])
}

/** Chamados, depois quem espera na ordem de chegada, depois o histórico do dia. */
export async function waitlist(userId: string, establishmentId: string): Promise<Entry[]> {
  return withUser(userId, async (tx) => (await tx.execute(sql`select public.waitlist(${establishmentId}) as r`))[0].r as Entry[])
}

export async function addToWaitlist(userId: string, input: Record<string, string>): Promise<'ok' | 'bad' | 'forbidden'> {
  const parsed = partyInput(false).extend({ establishmentId: z.uuid() }).safeParse(input)
  if (!parsed.success) return 'bad'
  const v = parsed.data
  const [row] = await withUser(userId, (tx) => tx.execute(sql`
    select public.waitlist_add(${v.establishmentId}, ${v.name}, ${v.whatsapp}, ${v.party}) as r`))
  return row.r as 'ok' | 'forbidden'
}
