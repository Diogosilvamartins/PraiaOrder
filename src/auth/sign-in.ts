import 'server-only'
import { APIError } from 'better-auth/api'
import type { SignInResult } from '@/features/auth/login'
import { passwordMatches } from './admin'
import { auth } from './server'

/** 'invalid' só quando a senha ou o usuário são recusados; banco fora do ar é 'unavailable'. */
export async function signInWithUsername(username: string, password: string, headers?: Headers): Promise<SignInResult> {
  try {
    const { token, user } = await auth().api.signInUsername({ body: { username, password }, headers: headers ?? new Headers() })
    // A senha pode ter sido redefinida entre a conferência e a criação da sessão.
    if (await passwordMatches(user.id, password)) return 'ok'
    await (await auth().$context).internalAdapter.deleteSession(token)
    return 'invalid'
  } catch (error) {
    if (error instanceof APIError && (error.status === 'UNAUTHORIZED' || error.status === 401)) return 'invalid'
    console.error('Falha no login', error)
    return 'unavailable'
  }
}
