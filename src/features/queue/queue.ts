import 'server-only'
import { sql } from 'drizzle-orm'
import { cookies } from 'next/headers'
import { z } from 'zod'
import { getDb } from '@/db/client'
import { hashToken } from '@/features/customer/session'
import type { About } from '@/features/profile/about'
import { partyInput } from './input'

export const QUEUE_COOKIE = 'praia_espera'
export type QueueEntry = { id: string; name: string; party: number; status: 'waiting' | 'called' | 'seated' | 'cancelled'; spot: string | null; ahead: number }
export type QueueView = { about: About; entry: QueueEntry | null }

const isCode = (code: string) => /^[0-9a-f]{32}$/.test(code)
const currentHash = async () => {
  const token = (await cookies()).get(QUEUE_COOKIE)?.value
  return token ? hashToken(token) : null
}

/** null quando o código não vale. Só devolve o lugar na fila de quem tem o cookie dele. */
export async function queueView(code: string): Promise<QueueView | null> {
  if (!isCode(code)) return null
  const [row] = await getDb().execute(sql`select private.queue_view(${code}, ${await currentHash()}) as view`)
  return row.view as QueueView | null
}

const joinInput = partyInput(true).extend({ key: z.uuid() })

/** Repetir com a mesma `key` não entra duas vezes. */
export async function joinQueue(code: string, input: unknown, token: string): Promise<'ok' | 'invalid' | 'busy' | 'gone'> {
  const parsed = joinInput.safeParse(input)
  if (!isCode(code)) return 'gone'
  if (!parsed.success) return 'invalid'
  const v = parsed.data
  const [row] = await getDb().execute(sql`
    select private.queue_join(${code}, ${v.key}::uuid, ${hashToken(token)}, ${v.name}, ${v.whatsapp}, ${v.party}) as result`)
  return row.result as 'ok' | 'busy' | 'gone'
}

export async function leaveQueue(code: string): Promise<void> {
  const hash = await currentHash()
  if (hash && isCode(code)) await getDb().execute(sql`select private.queue_leave(${code}, ${hash})`)
}
