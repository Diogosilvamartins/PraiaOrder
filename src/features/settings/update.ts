import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'
import { parsePrice } from '@/features/money'
import type { DayHours } from './hours'

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const schema = z.object({
  establishmentId: z.uuid(),
  enabled: z.boolean(),
  minutes: z.coerce.number().int().min(1).max(60),
  servicePercent: z.coerce.number().int().min(0).max(100).optional(),
  minOrderEnabled: z.boolean(),
  minOrder: z.string().transform(parsePrice).pipe(z.number().int()).optional(),
  hoursEnabled: z.boolean(),
  hours: z.array(z.object({ weekday: z.number().int().min(0).max(6), opens: time, closes: time })).max(7),
}).refine((v) => !v.hoursEnabled || v.hours.length > 0).refine((v) => !v.minOrderEnabled || (v.minOrder ?? 0) > 0)

export type SettingsInput = Record<keyof z.input<typeof schema>, unknown>

export async function updateSettings(actorId: string, input: SettingsInput) {
  const parsed = schema.safeParse(input)
  if (!parsed.success) return 'invalid' as const
  const v = parsed.data
  // O RLS só deixa o dono alterar; para os outros, nenhuma linha muda.
  return withUser(actorId, async (tx) => {
    const result = await tx.execute(sql`
      update public.establishments set auto_approve_enabled = ${v.enabled}, auto_approve_minutes = ${v.minutes},
        service_percent = coalesce(${v.servicePercent ?? null}::integer, service_percent),
        min_order_enabled = ${v.minOrderEnabled}, min_order_cents = coalesce(${v.minOrder ?? null}::integer, min_order_cents),
        hours_enabled = ${v.hoursEnabled}
      where id = ${v.establishmentId}`)
    if (result.count !== 1) return 'forbidden' as const
    // Desligado, os horários de antes continuam guardados.
    if (v.hoursEnabled) {
      await tx.execute(sql`delete from public.opening_hours where establishment_id = ${v.establishmentId}`)
      for (const day of v.hours) {
        await tx.execute(sql`insert into public.opening_hours (establishment_id, weekday, opens, closes)
          values (${v.establishmentId}, ${day.weekday}, ${day.opens}, ${day.closes})`)
      }
    }
    return 'ok' as const
  })
}

export async function openingHours(userId: string, establishmentId: string): Promise<DayHours[]> {
  return withUser(userId, async (tx) => Array.from(await tx.execute(sql`
    select weekday, to_char(opens, 'HH24:MI') as opens, to_char(closes, 'HH24:MI') as closes
    from public.opening_hours where establishment_id = ${establishmentId} order by weekday`)) as unknown as DayHours[])
}
