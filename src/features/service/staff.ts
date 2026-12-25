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
  z.object({ kind: z.enum(['close', 'void', 'reopen']), id: z.uuid() }),
  z.object({ kind: z.literal('service'), id: z.uuid(), waived: z.boolean() }),
  z.object({ kind: z.literal('pay'), id: z.uuid(), method: z.enum(['cash', 'card', 'pix']), cents: z.number().int().min(1).max(100_000_000), key: z.uuid() }),
])

export type ActResult = 'ok' | 'closed' | 'stale' | 'forbidden' | 'bad'

/** Uma mudança de estado. Quem confere perfil e estado atual é a função no banco. */
export async function act(userId: string, body: unknown): Promise<ActResult> {
  const parsed = input.safeParse(body)
  if (!parsed.success) return 'bad'
  return one<ActResult>(userId, call(parsed.data))
}

function call(a: z.infer<typeof input>): SQL {
  switch (a.kind) {
    case 'deliver': return sql`select public.deliver_order(${a.id}, ${a.station}) as r`
    case 'start':
    case 'ready': return sql`select public.prepare_order(${a.id}, ${a.station}, ${a.kind === 'start' ? 'preparing' : 'ready'}) as r`
    case 'approve':
    case 'reject': return sql`select public.decide_order(${a.id}, ${a.kind === 'approve'}) as r`
    case 'cancel': return sql`select public.cancel_order(${a.id}) as r`
    case 'resolve': return sql`select public.resolve_call(${a.id}) as r`
    case 'pay': return sql`select public.add_payment(${a.id}, ${a.method}, ${a.cents}, ${a.key}) as r`
    case 'close': return sql`select public.close_tab(${a.id}) as r`
    case 'void': return sql`select public.void_payment(${a.id}) as r`
    case 'reopen': return sql`select public.reopen_tab(${a.id}) as r`
    case 'service': return sql`select public.set_tab_service(${a.id}, ${a.waived}) as r`
  }
}

export type Tab = {
  id: string; spot: string; status: 'open' | 'closed'; waived: boolean; billRequested: boolean; opened: string
  subtotal: number; service: number; total: number; paid: number
  items: { name: string; quantity: number; cents: number }[]
  payments: { id: string; method: 'cash' | 'card' | 'pix'; cents: number; by: string | null; online: boolean }[]
}

export async function listTabs(userId: string, establishmentId: string): Promise<Tab[]> {
  return one<Tab[]>(userId, sql`select public.list_tabs(${establishmentId}) as r`)
}
