import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from '@/db/client'

const LIMIT = 600_000
/** O arquivo já vem reduzido e em JPEG do aparelho; aqui se confere que é mesmo. */
export const isImage = (data: Buffer) => data.length <= LIMIT && data.subarray(0, 3).toString('hex') === 'ffd8ff'

/** Logo, capa ou foto de produto, de um estabelecimento ativo. */
export async function readImage(id: string): Promise<Buffer | null> {
  if (!z.uuid().safeParse(id).success) return null
  const [row] = await getDb().execute(sql`select private.image(${id}) as data`)
  return row.data as Buffer | null
}
