import 'server-only'
import type { SQL } from 'drizzle-orm'
import { withUser } from '@/db/with-user'

export type WriteResult = 'ok' | 'bad' | 'duplicate' | 'forbidden' | 'failed'

const BY_CODE: Record<string, WriteResult> = { '42501': 'forbidden', '23503': 'forbidden', '23505': 'duplicate', '23514': 'bad' }

/** Traduz a recusa do banco em uma resposta para a tela. */
export async function writeResult(write: () => Promise<WriteResult>): Promise<WriteResult> {
  try {
    return await write()
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } }
    const known = BY_CODE[e.cause?.code ?? e.code ?? '']
    if (known) return known
    console.error('staffWrite', e.cause?.code ?? e.code)
    return 'failed'
  }
}

/** Uma escrita da equipe. Quem decide se pode é o RLS: sem permissão, nenhuma linha muda. */
export const staffWrite = (userId: string, statement: SQL): Promise<WriteResult> =>
  writeResult(async () => ((await withUser(userId, (tx) => tx.execute(statement))).count > 0 ? 'ok' : 'forbidden'))
