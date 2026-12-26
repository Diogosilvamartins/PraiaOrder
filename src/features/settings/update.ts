import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { AREAS, can, ROLES, type Area } from '@/auth/permissions'
import { withUser } from '@/db/with-user'
import { parsePrice } from '@/features/money'
import { PALETTES, type PaletteName } from '@/features/palette'
import { staffWrite } from '@/features/staff-write'
import type { DayHours } from './hours'

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const schema = z.object({
  establishmentId: z.uuid(),
  enabled: z.boolean(),
  minutes: z.coerce.number().int().min(1).max(60),
  servicePercent: z.coerce.number().int().min(0).max(100).optional(),
  /** Só o formulário do dono traz; aceita uma casa decimal, com vírgula ou ponto. */
  commissionPercent: z.preprocess((v) => (typeof v === 'string' ? v.replace(',', '.') : v), z.coerce.number().min(0).max(100).multipleOf(0.1).optional()),
  acceptingOrders: z.boolean(),
  callsToWaiter: z.boolean(),
  prepMinutes: z.coerce.number().int().min(0).max(600),
  hoursEnabled: z.boolean(),
  hours: z.array(z.object({ weekday: z.number().int().min(0).max(6), opens: time, closes: time })).max(7),
}).refine((v) => !v.hoursEnabled || v.hours.length > 0)

export type SettingsInput = Record<Exclude<keyof z.input<typeof schema>, 'commissionPercent'>, unknown> & { commissionPercent?: unknown }

export async function updateSettings(actorId: string, input: SettingsInput) {
  const parsed = schema.safeParse(input)
  if (!parsed.success) return 'bad' as const
  const v = parsed.data
  // O RLS só deixa o dono e o gerente alterar; para os outros, nenhuma linha muda.
  return withUser(actorId, async (tx) => {
    const result = await tx.execute(sql`
      update public.establishments set auto_approve_enabled = ${v.enabled}, auto_approve_minutes = ${v.minutes},
        service_percent = coalesce(${v.servicePercent ?? null}::integer, service_percent),
        commission_percent = coalesce(${v.commissionPercent ?? null}::numeric, commission_percent),
        accepting_orders = ${v.acceptingOrders}, prep_minutes = ${v.prepMinutes},
        hours_enabled = ${v.hoursEnabled}, calls_to_waiter = ${v.callsToWaiter}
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

const deliverySchema = z.object({
  establishmentId: z.uuid(),
  enabled: z.boolean(),
  fee: z.string().transform((text) => parsePrice(text)).pipe(z.number().max(100_000)),
  /** "lat,lng" ou vazio. */
  point: z.string().regex(/^(-?\d{1,2}(\.\d+)?,-?\d{1,3}(\.\d+)?)?$/).transform((text) => (text ? text.split(',').map(Number) : null))
    .pipe(z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)]).nullable()),
  /** Em quilômetros; null entrega em qualquer distância. */
  radius: z.union([z.null(), z.coerce.number().min(0.1).max(100)]),
}).refine((v) => v.radius === null || v.point)

export async function updateDelivery(actorId: string, input: Record<keyof z.input<typeof deliverySchema>, unknown>) {
  const parsed = deliverySchema.safeParse(input)
  if (!parsed.success) return 'bad' as const
  const { establishmentId, enabled, fee, point, radius } = parsed.data
  return staffWrite(actorId, sql`
    update public.establishments set delivery_enabled = ${enabled}, delivery_fee_cents = ${fee},
      delivery_radius_m = ${radius === null ? null : Math.round(radius * 1000)}::integer,
      lat = ${point?.[0] ?? null}::double precision, lng = ${point?.[1] ?? null}::double precision
    where id = ${establishmentId}`)
}

const paletteSchema = z.object({ establishmentId: z.uuid(), palette: z.enum(Object.keys(PALETTES) as [PaletteName, ...PaletteName[]]) })

export async function updatePalette(actorId: string, input: Record<keyof z.input<typeof paletteSchema>, unknown>) {
  const parsed = paletteSchema.safeParse(input)
  if (!parsed.success) return 'bad' as const
  return staffWrite(actorId, sql`update public.establishments set palette = ${parsed.data.palette} where id = ${parsed.data.establishmentId}`)
}

/** Ligado, o cliente paga pela própria tela; desligado, só pede a conta. O banco só aceita do dono. */
export async function updateCustomerPays(actorId: string, establishmentId: unknown, on: boolean) {
  const id = z.uuid().safeParse(establishmentId)
  if (!id.success) return 'bad' as const
  return staffWrite(actorId, sql`update public.establishments set customer_pays = ${on} where id = ${id.data}`)
}

/** `shown` traz `função:área` do que ficou ligado; o que o perfil permite e não veio fica escondido. O banco só aceita do dono. */
export async function updateAreas(actorId: string, establishmentId: unknown, shown: ReadonlySet<string>) {
  const id = z.uuid().safeParse(establishmentId)
  if (!id.success) return 'bad' as const
  const hidden = Object.fromEntries(ROLES.filter((role) => role !== 'owner').map((role) => [role,
    (Object.keys(AREAS) as Area[]).filter((area) => can(role, AREAS[area].action) && !shown.has(`${role}:${area}`))])
    .filter(([, areas]) => areas.length))
  return staffWrite(actorId, sql`update public.establishments set hidden_areas = ${JSON.stringify(hidden)}::jsonb where id = ${id.data}`)
}

export async function openingHours(userId: string, establishmentId: string): Promise<DayHours[]> {
  return withUser(userId, async (tx) => Array.from(await tx.execute(sql`
    select weekday, to_char(opens, 'HH24:MI') as opens, to_char(closes, 'HH24:MI') as closes
    from public.opening_hours where establishment_id = ${establishmentId} order by weekday`)) as unknown as DayHours[])
}
