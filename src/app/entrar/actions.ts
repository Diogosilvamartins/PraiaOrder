'use server'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { safeNext } from '@/auth/redirect'
import { auth } from '@/auth/server'
import { signInWithUsername } from '@/auth/sign-in'
import { attemptLogin } from '@/features/auth/login'
import { sessionUser } from '@/auth/session-check'
import { unsubscribe } from '@/features/push/push'

export async function login(form: FormData) {
  const next = safeNext(String(form.get('next') ?? ''))
  const requestHeaders = await headers()
  // Na Vercel este cabeçalho é preenchido por ela; em outro lugar o visitante poderia forjá-lo.
  const ip = process.env.VERCEL ? (requestHeaders.get('x-real-ip') ?? undefined) : undefined
  const result = await attemptLogin(form.get('username'), form.get('password'), (username, password) =>
    signInWithUsername(username, password, requestHeaders), ip)
  if (result !== 'ok') redirect(`/entrar?erro=${result}&next=${encodeURIComponent(next)}`)
  redirect(next)
}

export async function logout() {
  const current = await headers()
  const user = await sessionUser(current, { touch: false })
  // Quem sai para de receber aviso no celular.
  if (user) await unsubscribe(user.id, null)
  await auth().api.signOut({ headers: current })
  redirect('/entrar')
}
