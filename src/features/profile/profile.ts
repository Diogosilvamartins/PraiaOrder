import 'server-only'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from '@/db/client'
import { withUser } from '@/db/with-user'
import { parseBusinessPhone } from '@/features/customer/identity'
import { parseDocument, parseZip } from './document'

export type Profile = {
  description: string; legal_name: string; document: string | null; whatsapp: string | null; zip: string | null
  address: string; landmark: string; pix_key: string; logo: string | null; banner: string | null
}
const EMPTY: Omit<Profile, 'logo' | 'banner'> = { description: '', legal_name: '', document: null, whatsapp: null, zip: null, address: '', landmark: '', pix_key: '' }

/** Só o dono lê: para os outros perfis a linha não aparece. */
export async function profile(userId: string, establishmentId: string): Promise<Profile> {
  return withUser(userId, async (tx) => {
    const [row] = await tx.execute(sql`select description, legal_name, document, whatsapp, zip, address, landmark, pix_key
      from public.establishment_profiles where establishment_id = ${establishmentId}`)
    const images = await tx.execute(sql`select kind, id from public.establishment_images where establishment_id = ${establishmentId}`)
    const image = (kind: string) => (images.find((i) => i.kind === kind)?.id as string | undefined) ?? null
    return { ...EMPTY, ...row, logo: image('logo'), banner: image('banner') } as Profile
  })
}

const text = (max: number) => z.string().trim().max(max)
/** Vazio apaga; preenchido errado é recusado, em vez de sumir calado. */
const optional = (parse: (value: string) => string | null) => z.string().max(60).transform((value, ctx) => {
  if (!value.trim()) return null
  const parsed = parse(value)
  if (!parsed) ctx.addIssue({ code: 'custom', message: 'inválido' })
  return parsed
})

const schema = z.discriminatedUnion('section', [
  z.object({ section: z.literal('identidade'), establishmentId: z.uuid(), name: text(80).min(1), description: text(500) }),
  z.object({
    section: z.literal('endereco'), establishmentId: z.uuid(), legalName: text(120), document: optional(parseDocument),
    whatsapp: optional(parseBusinessPhone), zip: optional(parseZip), address: text(200), landmark: text(200),
  }),
  z.object({ section: z.literal('pagamentos'), establishmentId: z.uuid(), pixKey: text(120) }),
])

export async function updateProfile(userId: string, input: Record<string, string>): Promise<'ok' | 'bad' | 'forbidden'> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) return 'bad'
  const v = parsed.data
  return withUser(userId, async (tx) => {
    const [row] = await tx.execute(sql`select private.role_in(${v.establishmentId}) as role`)
    if (row.role !== 'owner') return 'forbidden'
    const save = (columns: SQL, values: SQL, set: SQL) => tx.execute(sql`insert into public.establishment_profiles (establishment_id, ${columns})
      values (${v.establishmentId}, ${values}) on conflict (establishment_id) do update set ${set}`)
    if (v.section === 'identidade') {
      await tx.execute(sql`update public.establishments set name = ${v.name} where id = ${v.establishmentId} and name <> ${v.name}`)
      await save(sql`description`, sql`${v.description}`, sql`description = excluded.description`)
    } else if (v.section === 'endereco') {
      await save(sql`legal_name, document, whatsapp, zip, address, landmark`,
        sql`${v.legalName}, ${v.document}, ${v.whatsapp}, ${v.zip}, ${v.address}, ${v.landmark}`,
        sql`legal_name = excluded.legal_name, document = excluded.document, whatsapp = excluded.whatsapp, zip = excluded.zip,
          address = excluded.address, landmark = excluded.landmark`)
    } else {
      await save(sql`pix_key`, sql`${v.pixKey}`, sql`pix_key = excluded.pix_key`)
    }
    return 'ok'
  })
}

export const IMAGE_LIMIT = 600_000
const imageKind = z.enum(['logo', 'banner'])

/** `data` null só remove. O arquivo já vem reduzido e em JPEG do aparelho; aqui se confere que é mesmo. */
export async function saveImage(userId: string, establishmentId: string, kind: unknown, data: Buffer | null): Promise<'ok' | 'bad' | 'forbidden'> {
  const which = imageKind.safeParse(kind)
  if (!which.success || !z.uuid().safeParse(establishmentId).success) return 'bad'
  if (data && (data.length > IMAGE_LIMIT || data.subarray(0, 3).toString('hex') !== 'ffd8ff')) return 'bad'
  return withUser(userId, async (tx) => {
    const [row] = await tx.execute(sql`select private.role_in(${establishmentId}) as role`)
    if (row.role !== 'owner') return 'forbidden'
    await tx.execute(sql`delete from public.establishment_images where establishment_id = ${establishmentId} and kind = ${which.data}`)
    if (data) {
      await tx.execute(sql`insert into public.establishment_images (establishment_id, kind, data)
        values (${establishmentId}, ${which.data}, decode(${data.toString('base64')}, 'base64'))`)
    }
    return 'ok'
  })
}

export async function readImage(id: string): Promise<Buffer | null> {
  if (!z.uuid().safeParse(id).success) return null
  const [row] = await getDb().execute(sql`select private.image(${id}) as data`)
  return row.data as Buffer | null
}

/** Chave Pix que a equipe mostra ao receber. */
export async function pixKey(userId: string, establishmentId: string): Promise<string | null> {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`select public.pix_key(${establishmentId}) as key`))
  return row.key as string | null
}
