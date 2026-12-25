import 'server-only'
import { sql } from 'drizzle-orm'
import { parsePassword, usernameToEmail } from '@/auth/username'
import { withUser } from '@/db/with-user'
import { attemptLogin, type SignInResult } from './login'

export type ChangeResult = 'ok' | 'invalid' | 'wrong_current' | 'locked' | 'unavailable' | 'failed'

export async function changeOwnPassword(
  input: { userId: string; current: unknown; next: unknown },
  deps: { verify: (email: string, password: string) => Promise<SignInResult>; update: (password: string) => Promise<boolean> },
): Promise<ChangeResult> {
  const [profile] = await withUser(input.userId, (tx) =>
    tx.execute(sql`select username from public.profiles where user_id = ${input.userId}`))
  if (!profile) return 'failed'
  const username = profile.username as string
  const next = parsePassword(input.next, username)
  if (!next) return 'invalid'

  // Passa pelo mesmo limite do login, para a sessão aberta não virar adivinhação de senha.
  const current = await attemptLogin(username, input.current, (_, password) => deps.verify(usernameToEmail(username), password))
  if (current === 'invalid') return 'wrong_current'
  if (current !== 'ok') return current
  return (await deps.update(next)) ? 'ok' : 'failed'
}
