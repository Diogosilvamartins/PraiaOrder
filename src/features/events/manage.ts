import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'
import { isImage } from '@/features/image'
import { staffWrite, writeResult, type WriteResult } from '@/features/staff-write'
import type { StaffEvent } from './types'

/** Os que ainda vão acontecer primeiro; os que já passaram ficam no fim. */
export async function events(userId: string, establishmentId: string): Promise<StaffEvent[]> {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`
    select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'title', v.title, 'description', v.description, 'startsAt', v.starts_at,
      'when', coalesce(to_char(v.starts_at at time zone 'America/Bahia', 'YYYY-MM-DD"T"HH24:MI'), ''), 'active', v.active, 'over', v.over,
      'image', (select i.id from public.event_images i where i.event_id = v.id)) order by v.over, v.starts_at nulls last, v.created_at), '[]'::jsonb) as list
    from (select x.*, coalesce(x.starts_at <= now() - interval '6 hours', false) as over from public.establishment_events x where x.establishment_id = ${establishmentId}) v`))
  return row.list as StaffEvent[]
}

const schema = z.object({
  establishmentId: z.uuid(), id: z.uuid().optional(),
  title: z.string().trim().min(1).max(80), description: z.string().trim().max(300),
  when: z.union([z.literal('').transform(() => null), z.iso.datetime({ local: true, offset: false })]),
  /** 'keep' não mexe na foto; 'remove' tira; 'new' troca pela que veio em `image`. */
  photo: z.enum(['keep', 'remove', 'new']),
})

/** Cria ou altera com a foto, tudo ou nada. Quem decide se pode é o RLS. */
export async function saveEvent(userId: string, input: Record<string, string>, image: Buffer | null): Promise<WriteResult> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) return 'bad'
  const v = parsed.data
  if (v.photo === 'new' && !(image && isImage(image))) return 'bad'
  const startsAt = sql`${v.when}::timestamp at time zone 'America/Bahia'`
  return writeResult(() => withUser(userId, async (tx) => {
    const [row] = v.id
      ? await tx.execute(sql`update public.establishment_events set title = ${v.title}, description = ${v.description}, starts_at = ${startsAt}
          where id = ${v.id} and establishment_id = ${v.establishmentId} returning id`)
      : await tx.execute(sql`insert into public.establishment_events (establishment_id, title, description, starts_at)
          values (${v.establishmentId}, ${v.title}, ${v.description}, ${startsAt}) returning id`)
    if (!row) return 'forbidden'
    if (v.photo !== 'keep') await tx.execute(sql`delete from public.event_images where event_id = ${row.id}`)
    if (v.photo === 'new') {
      await tx.execute(sql`insert into public.event_images (establishment_id, event_id, data)
        values (${v.establishmentId}, ${row.id}, decode(${image!.toString('base64')}, 'base64'))`)
    }
    return 'ok'
  }))
}

export async function changeEvent(userId: string, input: Record<string, string>): Promise<WriteResult> {
  const parsed = z.object({ establishmentId: z.uuid(), id: z.uuid(), intent: z.enum(['toggle', 'delete']) }).safeParse(input)
  if (!parsed.success) return 'bad'
  const { establishmentId, id, intent } = parsed.data
  const where = sql`id = ${id} and establishment_id = ${establishmentId}`
  return staffWrite(userId, intent === 'toggle'
    ? sql`update public.establishment_events set active = not active where ${where}`
    : sql`delete from public.establishment_events where ${where}`)
}
