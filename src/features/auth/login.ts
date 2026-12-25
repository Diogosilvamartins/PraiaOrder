import 'server-only'
import { sql } from 'drizzle-orm'
import { parseUsername, usernameToEmail } from '@/auth/username'
import { getDb } from '@/db/client'

export type SignInResult = 'ok' | 'invalid' | 'unavailable'
export type LoginResult = SignInResult | 'locked'

const PER_USER = 5
// Uma barraca inteira sai pelo mesmo IP, por isso o limite é bem maior que o de um usuário.
const PER_IP = 30

const register = async (key: string, max: number) => {
  const [row] = await getDb().execute(sql`select private.register_login_attempt(${key}, ${max}) as allowed`)
  return row.allowed === true
}
const undo = (key: string) => getDb().execute(sql`select private.undo_login_attempt(${key})`)

/** `signIn` devolve 'invalid' só quando o Auth recusa a senha; qualquer outro erro é 'unavailable'. */
export async function attemptLogin(
  rawUsername: unknown,
  password: unknown,
  signIn: (email: string, password: string) => Promise<SignInResult>,
  ip?: string,
): Promise<LoginResult> {
  const username = parseUsername(rawUsername)
  if (!username || typeof password !== 'string' || !password || password.length > 200) return 'invalid'

  // ':' não existe em nome de usuário, então as duas chaves nunca colidem.
  const ipKey = ip ? `ip:${ip}` : undefined
  // A tentativa é contada antes de conferir a senha, para pedidos simultâneos não furarem o limite.
  if (ipKey && !(await register(ipKey, PER_IP))) return 'locked'
  if (!(await register(username, PER_USER))) return 'locked'

  const result = await signIn(usernameToEmail(username), password)
  if (result === 'invalid') return result
  if (ipKey) await undo(ipKey)
  if (result === 'ok') await getDb().execute(sql`select private.clear_login_attempts(${username})`)
  else await undo(username)
  return result
}
