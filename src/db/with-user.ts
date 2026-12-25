import 'server-only'
import { sql } from 'drizzle-orm'
import { getDb } from './client'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type Tx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0]

/**
 * Única porta de acesso aos dados de um usuário. A conexão entra como `app_server`, que não lê
 * nada; dentro da transação ela assume o usuário verificado e o RLS passa a decidir.
 * `userId` precisa vir de `requireUser()`, nunca de formulário ou URL.
 */
export async function withUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!UUID.test(userId)) throw new Error('userId inválido')
  const claims = JSON.stringify({ sub: userId, role: 'authenticated' })
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`select set_config('request.jwt.claims', ${claims}, true)`)
    await tx.execute(sql`set local role authenticated`)
    return fn(tx)
  })
}
