import 'server-only'
import { sql } from 'drizzle-orm'
import { notFound } from 'next/navigation'
import { z } from 'zod'
import type { PaletteName } from '@/features/palette'
import type { HiddenAreas, MemberRole } from '@/auth/permissions'
import { withUser } from '@/db/with-user'

export type Establishment = {
  id: string; name: string; status: 'active' | 'suspended'
  auto_approve_enabled: boolean; auto_approve_minutes: number; service_percent: number; /** 0 é desligada. */ commission_percent: number
  hours_enabled: boolean; calls_to_waiter: boolean; accepting_orders: boolean; prep_minutes: number; queue_code: string; /** Endereço da página de apresentação. */ slug: string
  delivery_enabled: boolean; delivery_fee_cents: number; delivery_radius_m: number | null; lat: number | null; lng: number | null
  request_cancel?: boolean
  role: MemberRole | null
  /** Áreas do menu que o dono escondeu de cada função. */ hidden_areas: HiddenAreas
  palette: PaletteName
  /** O cliente paga pela própria tela. */ customer_pays: boolean
}

export async function myEstablishments(userId: string) {
  return withUser(userId, async (tx) => Array.from(await tx.execute(sql`
    select e.id, e.name, e.status from public.establishments e
    join public.memberships m on m.establishment_id = e.id and m.user_id = ${userId}
    order by e.name`)) as { id: string; name: string; status: string }[])
}

export async function isPlatformAdmin(userId: string) {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`select private.is_platform_admin() as ok`))
  return row.ok === true
}

/** Responde 404 tanto para quem não é da equipe quanto para um id que não existe. */
export async function memberContext(userId: string, establishmentId: string): Promise<Establishment> {
  if (!z.uuid().safeParse(establishmentId).success) notFound()
  const [row] = await withUser(userId, (tx) => tx.execute(sql`
    select m.request_cancel, e.id, e.name, e.status, e.auto_approve_enabled, e.auto_approve_minutes, e.service_percent,
      e.hours_enabled, e.accepting_orders, e.prep_minutes, e.queue_code, e.slug, e.calls_to_waiter,
      e.delivery_enabled, e.delivery_fee_cents, e.delivery_radius_m, e.lat, e.lng, e.hidden_areas, e.palette, e.customer_pays, e.commission_percent::float8 as commission_percent, private.role_in(e.id) as role
    from public.establishments e
    join public.memberships m on m.establishment_id = e.id and m.user_id = ${userId}
    where e.id = ${establishmentId}`))
  if (!row) notFound()
  return row as unknown as Establishment
}

export async function team(userId: string, establishmentId: string) {
  return withUser(userId, async (tx) => Array.from(await tx.execute(sql`
    select m.user_id, m.role, m.request_cancel, p.username, private.can_manage_account(m.user_id, m.establishment_id) as manageable
    from public.memberships m left join public.profiles p on p.user_id = m.user_id
    where m.establishment_id = ${establishmentId} order by p.username`)) as
    { user_id: string; role: MemberRole; username: string | null; manageable: boolean; request_cancel: boolean }[])
}
