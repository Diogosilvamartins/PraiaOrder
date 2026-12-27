import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { getDb } from '@/db/client'
import { withUser } from '@/db/with-user'
import { sql } from 'drizzle-orm'
import type { MemberRole } from '@/auth/permissions'
import { createAccount } from '@/auth/admin'
import { signInWithUsername } from '@/auth/sign-in'

/** O que o cliente informa depois do QR; sem isso o pedido é recusado. */
export const identifyCustomer = (hash: string) =>
  getDb().execute(sql`select private.identify_customer(${hash}, 'Ana', '5573999990000')`)

/** Superusuário local: usado só para montar cenários, nunca pela aplicação. */
export const root = postgres('postgresql://postgres:postgres@127.0.0.1:54322/praia', { max: 2 })

export const uniqueName = (prefix = 'u') => `${prefix}.${randomUUID().slice(0, 8)}`
export const DEFAULT_PASSWORD = 'senha-de-teste-123'

export async function newUser(username = uniqueName()): Promise<string> {
  const account = await createAccount(username, DEFAULT_PASSWORD)
  if (typeof account === 'string') throw new Error(account)
  return account.id
}

export const canLogin = async (username: string, password: string) =>
  (await signInWithUsername(username, password)) === 'ok'

export async function newEstablishment(name = 'Barraca') {
  const [row] = await root`insert into public.establishments (name) values (${name}) returning id`
  return row.id as string
}

/** Liga a proteção contra cobrança duplicada no nível pedido. A aplicação não tem função que faça isso. */
export async function protectPayments(establishmentId: string, level: 'online' | 'completa') {
  await root`insert into public.payment_protection (establishment_id, level) values (${establishmentId}, ${level})
    on conflict (establishment_id) do update set level = excluded.level, changed_at = now()`
}

export async function addMember(establishmentId: string, userId: string, role: MemberRole) {
  await root`insert into public.memberships (establishment_id, user_id, role) values (${establishmentId}, ${userId}, ${role})`
}

export async function member(establishmentId: string, role: MemberRole) {
  const id = await newUser()
  await addMember(establishmentId, id, role)
  return id
}

export async function platformAdmin() {
  const id = await newUser()
  await root`insert into public.platform_admins (user_id) values (${id})`
  return id
}

/** Roda uma consulta como o usuário, do mesmo jeito que a aplicação roda. */
export const asUser = (userId: string, query: ReturnType<typeof sql>) =>
  withUser(userId, async (tx) => Array.from(await tx.execute(query)) as Record<string, unknown>[])

export const affected = (userId: string, query: ReturnType<typeof sql>) =>
  withUser(userId, async (tx) => (await tx.execute(query)).count)

/** Retorna o código SQLSTATE da falha, ou 'ok'. */
export async function errorCode(p: Promise<unknown>): Promise<string> {
  try { await p; return 'ok' } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } }
    return err.cause?.code ?? err.code ?? 'desconhecido'
  }
}
