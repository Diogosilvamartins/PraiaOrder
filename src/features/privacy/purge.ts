import 'server-only'
import { sql } from 'drizzle-orm'
import { getDb } from '@/db/client'

const HOUR_MS = 3_600_000
let nextTry = 0

/** Apaga dados pessoais vencidos. O banco faz no máximo uma vez por dia; aqui, no máximo uma pergunta por hora. */
export async function purgeOldPersonalData(): Promise<void> {
  if (Date.now() < nextTry) return
  nextTry = Date.now() + HOUR_MS
  try {
    await getDb().execute(sql`select private.purge_personal_data()`)
  } catch (error) {
    console.error('Limpeza de dados pessoais falhou', error instanceof Error ? error.message : '')
  }
}
