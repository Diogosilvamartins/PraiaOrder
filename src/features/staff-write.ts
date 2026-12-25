import 'server-only'
import type { SQL } from 'drizzle-orm'
import { withUser } from '@/db/with-user'

export type WriteResult = 'ok' | 'bad' | 'duplicate' | 'forbidden' | 'failed'

const BY_CODE: Record<string, WriteResult> = { '42501': 'forbidden', '23503': 'forbidden', '23505': 'duplicate', '23514': 'bad' }

/** Uma escrita da equipe. Quem decide se pode é o RLS: sem permissão, nenhuma linha muda. */
export async function staffWrite(userId: string, statement: SQL): Promise<WriteResult> {
  try {
    const result = await withUser(userId, (tx) => tx.execute(statement))
    return result.count > 0 ? 'ok' : 'forbidden'
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } }
    const known = BY_CODE[e.cause?.code ?? e.code ?? '']
    if (known) return known
    console.error('staffWrite', e.cause?.code ?? e.code)
    return 'failed'
  }
}
