import 'server-only'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { safeNext } from './redirect'
import { sessionUser } from './session-check'

/** A única checagem que vale: o middleware só olha se existe um cookie. */
export async function requireUser(): Promise<{ id: string }> {
  const requestHeaders = await headers()
  const user = await sessionUser(requestHeaders)
  if (!user) redirect(`/entrar?next=${encodeURIComponent(safeNext(requestHeaders.get('x-path')))}`)
  return user
}
