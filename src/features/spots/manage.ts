import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'
import { staffWrite, type WriteResult } from '@/features/staff-write'

export type Spot = { id: string; label: string; active: boolean; seats: number; qr_token: string }
export type Sector = { id: string; name: string; spots: Spot[] }

export const spotName = (spot: Pick<Spot, 'label'>) => `Mesa ${spot.label}`

export async function sectors(userId: string, establishmentId: string): Promise<Sector[]> {
  return withUser(userId, async (tx) => Array.from(await tx.execute(sql`
    select s.id, s.name, coalesce((select jsonb_agg(to_jsonb(p) order by length(p.label), p.label)
      from public.spots p where p.sector_id = s.id), '[]'::jsonb) as spots
    from public.sectors s where s.establishment_id = ${establishmentId} order by s.created_at`)) as unknown as Sector[])
}

const seats = z.coerce.number().int().min(1).max(50)

export async function changeSpots(userId: string, input: Record<string, string>): Promise<WriteResult> {
  const est = z.uuid().safeParse(input.establishmentId)
  const id = z.uuid().safeParse(input.id)
  if (!est.success) return 'bad'
  const where = () => sql`id = ${id.data!} and establishment_id = ${est.data}`

  switch (input.intent) {
    case 'add-sector': {
      const name = z.string().trim().min(1).max(60).safeParse(input.name)
      return name.success
        ? staffWrite(userId, sql`insert into public.sectors (establishment_id, name) values (${est.data}, ${name.data})`)
        : 'bad'
    }
    case 'add-spot': {
      const v = z.object({ sectorId: z.uuid(), label: z.string().trim().min(1).max(20), seats }).safeParse(input)
      return v.success
        ? staffWrite(userId, sql`insert into public.spots (establishment_id, sector_id, kind, label, seats)
            values (${est.data}, ${v.data.sectorId}, 'table', ${v.data.label}, ${v.data.seats})`)
        : 'bad'
    }
    case 'add-next': {
      const v = z.object({ sectorId: z.uuid() }).safeParse(input)
      // O número sai do banco: o maior do estabelecimento, mais um.
      return v.success
        ? staffWrite(userId, sql`insert into public.spots (establishment_id, sector_id, kind, label)
            select ${est.data}::uuid, ${v.data.sectorId}::uuid, 'table',
              (coalesce(max(label::int) filter (where label ~ '^[0-9]{1,6}$'), 0) + 1)::text
            from public.spots where establishment_id = ${est.data}`)
        : 'bad'
    }
    case 'seats': {
      const n = seats.safeParse(input.seats)
      return id.success && n.success ? staffWrite(userId, sql`update public.spots set seats = ${n.data} where ${where()}`) : 'bad'
    }
    case 'toggle-spot':
      return id.success ? staffWrite(userId, sql`update public.spots set active = not active where ${where()}`) : 'bad'
    case 'rotate-qr': {
      if (!id.success) return 'bad'
      const [row] = await withUser(userId, (tx) => tx.execute(sql`select public.rotate_spot_qr(${id.data}) as ok`))
      return row.ok === true ? 'ok' : 'forbidden'
    }
    case 'delete-spot':
      return id.success ? staffWrite(userId, sql`delete from public.spots where ${where()}`) : 'bad'
    case 'delete-sector':
      return id.success ? staffWrite(userId, sql`delete from public.sectors where ${where()}`) : 'bad'
    default:
      return 'bad'
  }
}
