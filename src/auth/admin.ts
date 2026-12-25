import 'server-only'
import { auth } from './server'
import { usernameToEmail } from './username'

// Estas funções mexem em qualquer conta, sem RLS: confira a permissão no banco ANTES de usá-las.

export async function createAccount(username: string, password: string): Promise<{ id: string } | 'taken' | 'failed'> {
  const ctx = await auth().$context
  const email = usernameToEmail(username)
  if (await ctx.internalAdapter.findUserByEmail(email)) return 'taken'
  let id: string
  try {
    const user = await ctx.internalAdapter.createUser(
      { email, name: username, username, displayUsername: username, emailVerified: true },
      { method: 'email-password' },
    )
    id = user.id
  } catch (error) {
    // Duas criações simultâneas com o mesmo nome: o índice único decide.
    if (await ctx.internalAdapter.findUserByEmail(email)) return 'taken'
    console.error('Falha ao criar conta', error)
    return 'failed'
  }
  try {
    await ctx.internalAdapter.linkAccount({
      userId: id, accountId: id, providerId: 'credential', password: await ctx.password.hash(password),
    })
  } catch (error) {
    await deleteAccount(id)
    console.error('Falha ao gravar a senha', error)
    return 'failed'
  }
  return { id }
}

/** Troca a senha e derruba todas as sessões da conta. */
export async function setPassword(userId: string, password: string): Promise<boolean> {
  try {
    const ctx = await auth().$context
    await ctx.internalAdapter.updatePassword(userId, await ctx.password.hash(password))
    await ctx.internalAdapter.deleteUserSessions(userId)
    return true
  } catch (error) {
    console.error('Falha ao redefinir senha', { userId, error })
    return false
  }
}

export async function deleteAccount(userId: string): Promise<void> {
  try {
    const ctx = await auth().$context
    await ctx.internalAdapter.deleteUser(userId)
  } catch (error) {
    console.error('Conta sem vínculo não pôde ser apagada', { userId, error })
  }
}

/** Confere a senha sem abrir uma sessão nova. */
export async function passwordMatches(userId: string, password: string): Promise<boolean> {
  const ctx = await auth().$context
  const account = await ctx.internalAdapter.findCredentialAccount(userId)
  return !!account?.password && ctx.password.verify({ hash: account.password, password })
}
