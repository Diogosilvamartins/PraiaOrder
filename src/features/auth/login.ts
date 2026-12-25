import 'server-only'
import { sql } from 'drizzle-orm'
import { parseUsername, usernameToEmail } from '@/auth/username'
import { getDb } from '@/db/client'

export type LoginResult = 'ok' | 'invalid' | 'locked'

/** `signIn` devolve true quando o Auth aceita a senha. */
export async function attemptLogin(
  rawUsername: unknown,
  password: unknown,
  signIn: (email: string, password: string) => Promise<boolean>,
): Promise<LoginResult> {
  const username = parseUsername(rawUsername)
  if (!username || typeof password !== 'string' || !password || password.length > 200) return 'invalid'

  // A tentativa é contada antes de conferir a senha, para pedidos simultâneos não furarem o limite.
  const [row] = await getDb().execute(sql`select private.register_login_attempt(${username}) as allowed`)
  if (!row.allowed) return 'locked'
  if (!(await signIn(usernameToEmail(username), password))) return 'invalid'
  await getDb().execute(sql`select private.clear_login_attempts(${username})`)
  return 'ok'
}
