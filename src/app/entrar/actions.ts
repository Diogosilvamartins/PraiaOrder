'use server'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { safeNext } from '@/auth/redirect'
import { toSignInResult } from '@/auth/sign-in'
import { supabaseServer } from '@/auth/supabase'
import { attemptLogin } from '@/features/auth/login'

export async function login(form: FormData) {
  const next = safeNext(String(form.get('next') ?? ''))
  const supabase = await supabaseServer()
  // Cabeçalho preenchido pela Cloudflare; fora dela não existe e vale só o limite por usuário.
  const ip = (await headers()).get('cf-connecting-ip') ?? undefined
  const result = await attemptLogin(form.get('username'), form.get('password'), async (email, password) =>
    toSignInResult((await supabase.auth.signInWithPassword({ email, password })).error), ip)
  if (result !== 'ok') redirect(`/entrar?erro=${result}&next=${encodeURIComponent(next)}`)
  redirect(next)
}

export async function logout() {
  const supabase = await supabaseServer()
  await supabase.auth.signOut({ scope: 'local' })
  redirect('/entrar')
}
