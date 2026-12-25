import 'server-only'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'

export type Feed = { rev: string; alerts: string[] }
export type WaiterCall = { id: string; spot_name: string; time: string }

const one = async <T>(userId: string, query: SQL) =>
  withUser(userId, async (tx) => (await tx.execute(query))[0].r as T)

/** Também aplica a aprovação por prazo. null para quem não é da equipe. */
export async function staffFeed(userId: string, establishmentId: string): Promise<Feed | null> {
  if (!z.uuid().safeParse(establishmentId).success) return null
  return one<Feed | null>(userId, sql`select public.staff_feed(${establishmentId}) as r`)
}

export async function openCalls(userId: string, establishmentId: string): Promise<WaiterCall[]> {
  return withUser(userId, async (tx) => Array.from(await tx.execute(sql`
    select id, spot_name, to_char(created_at at time zone 'America/Bahia', 'HH24:MI') as time
    from public.waiter_calls where establishment_id = ${establishmentId} and resolved_at is null
    order by created_at`)) as unknown as WaiterCall[])
}

const station = z.enum(['kitchen', 'bar'])
const input = z.discriminatedUnion('kind', [
  z.object({ kind: z.enum(['approve', 'reject', 'cancel', 'resolve']), id: z.uuid() }),
  z.object({ kind: z.enum(['start', 'ready', 'deliver']), id: z.uuid(), station }),
])

export type ActResult = 'ok' | 'stale' | 'forbidden' | 'bad'

/** Uma mudança de estado. Quem confere perfil e estado atual é a função no banco. */
export async function act(userId: string, body: unknown): Promise<ActResult> {
  const parsed = input.safeParse(body)
  if (!parsed.success) return 'bad'
  const a = parsed.data
  const query = 'station' in a
    ? a.kind === 'deliver'
      ? sql`select public.deliver_order(${a.id}, ${a.station}) as r`
      : sql`select public.prepare_order(${a.id}, ${a.station}, ${a.kind === 'start' ? 'preparing' : 'ready'}) as r`
    : a.kind === 'resolve'
      ? sql`select public.resolve_call(${a.id}) as r`
      : a.kind === 'cancel'
        ? sql`select public.cancel_order(${a.id}) as r`
        : sql`select public.decide_order(${a.id}, ${a.kind === 'approve'}) as r`
  return one<ActResult>(userId, query)
}
