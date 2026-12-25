import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'

const schema = z.object({
  establishmentId: z.uuid(),
  enabled: z.boolean(),
  minutes: z.coerce.number().int().min(1).max(60),
})

export async function updateApproval(actorId: string, input: { establishmentId: string; enabled: boolean; minutes: unknown }) {
  const parsed = schema.safeParse(input)
  if (!parsed.success) return 'invalid' as const
  const { establishmentId, enabled, minutes } = parsed.data
  // O RLS só deixa o dono alterar; para os outros, nenhuma linha muda.
  const result = await withUser(actorId, (tx) => tx.execute(sql`
    update public.establishments set auto_approve_enabled = ${enabled}, auto_approve_minutes = ${minutes}
    where id = ${establishmentId}`))
  return result.count === 1 ? ('ok' as const) : ('forbidden' as const)
}
