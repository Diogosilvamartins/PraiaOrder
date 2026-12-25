import 'server-only'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { sessionUser } from './session-check'

/** A única checagem que vale: o middleware só olha se existe um cookie. */
export async function requireUser(): Promise<{ id: string }> {
  const user = await sessionUser(await headers())
  if (!user) redirect('/entrar')
  return user
}
