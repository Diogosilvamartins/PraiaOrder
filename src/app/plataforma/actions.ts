'use server'
import { sql } from 'drizzle-orm'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { requireUser } from '@/auth/session'
import { withUser } from '@/db/with-user'
import { PROTECTION_LEVELS, type ProtectionLevel } from '@/features/messages'
import { createEstablishmentWithOwner } from '@/features/team/accounts'

export async function createPlace(form: FormData) {
  const user = await requireUser()
  const result = await createEstablishmentWithOwner({
    actorId: user.id, name: String(form.get('name') ?? ''),
    username: String(form.get('username') ?? ''), password: String(form.get('password') ?? ''),
  })
  redirect(`/plataforma?m=${result.ok ? 'ok' : result.error}`)
}

export async function markFee(form: FormData) {
  const user = await requireUser()
  const input = z.object({ id: z.uuid(), change: z.coerce.number().pipe(z.union([z.literal(1), z.literal(-1)])) }).safeParse({
    id: form.get('id'), change: form.get('change'),
  })
  if (!input.success) redirect('/plataforma?m=invalid')
  // A função do banco recusa quem não é admin da plataforma.
  await withUser(user.id, (tx) => tx.execute(sql`select public.mark_fee(${input.data.id}, ${input.data.change})`))
  const q = String(form.get('q') ?? '')
  redirect(`/plataforma?${new URLSearchParams({ m: 'ok', ...(q && { q }) })}`)
}

export async function setStatus(form: FormData) {
  const user = await requireUser()
  const input = z.object({ id: z.uuid(), status: z.enum(['active', 'suspended']) }).safeParse({
    id: form.get('id'), status: form.get('status'),
  })
  if (!input.success) redirect('/plataforma?m=invalid')
  // A função do banco recusa quem não é admin da plataforma.
  await withUser(user.id, (tx) =>
    tx.execute(sql`select public.set_establishment_status(${input.data.id}, ${input.data.status})`))
  redirect('/plataforma?m=ok')
}

export async function setPaymentLevel(form: FormData) {
  const user = await requireUser()
  const input = z.object({
    id: z.uuid(),
    level: z.enum(Object.keys(PROTECTION_LEVELS) as [ProtectionLevel, ...ProtectionLevel[]]),
    confirmations: z.array(z.enum(['published', 'inventory', 'over_reserved'])),
  }).safeParse({ id: form.get('id'), level: form.get('level'), confirmations: form.getAll('confirm') })
  if (!input.success) redirect('/plataforma?m=invalid')
  // A função do banco recusa quem não é admin da plataforma e confere as condições.
  const { id, level, confirmations } = input.data
  const [row] = await withUser(user.id, (tx) => tx.execute(
    sql`select public.set_payment_level(${id}, ${level}, ${JSON.stringify(confirmations)}::jsonb) as missing`))
  const missing = row.missing as string[]
  const q = String(form.get('q') ?? '')
  redirect(`/plataforma?${new URLSearchParams({ ...(missing.length ? { m: 'level', missing: missing.join(',') } : { m: 'ok' }), ...(q && { q }) })}`)
}
