import { createClient } from '@supabase/supabase-js'
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { withUser } from '@/db/with-user'
import { sql } from 'drizzle-orm'
import type { MemberRole } from '@/auth/permissions'
import { usernameToEmail } from '@/auth/username'

/** Superusuário local: usado só para montar cenários, nunca pela aplicação. */
export const root = postgres('postgresql://postgres:postgres@127.0.0.1:54322/postgres', { max: 2 })

export const admin = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
})

export const uniqueName = (prefix = 'u') => `${prefix}.${randomUUID().slice(0, 8)}`

export async function newUser(username = uniqueName()): Promise<string> {
  const { data, error } = await admin.auth.admin.createUser({
    email: usernameToEmail(username), password: 'senha-de-teste-123', email_confirm: true,
  })
  if (error) throw error
  return data.user.id
}

export async function newEstablishment(name = 'Barraca') {
  const [row] = await root`insert into public.establishments (name) values (${name}) returning id`
  return row.id as string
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
