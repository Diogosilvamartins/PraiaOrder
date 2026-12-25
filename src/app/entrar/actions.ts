'use server'
import { redirect } from 'next/navigation'
import { safeNext } from '@/auth/redirect'
import { supabaseServer } from '@/auth/supabase'
import { attemptLogin } from '@/features/auth/login'

export async function login(form: FormData) {
  const next = safeNext(String(form.get('next') ?? ''))
  const supabase = await supabaseServer()
  const result = await attemptLogin(form.get('username'), form.get('password'), async (email, password) =>
    !(await supabase.auth.signInWithPassword({ email, password })).error)
  if (result !== 'ok') redirect(`/entrar?erro=${result}&next=${encodeURIComponent(next)}`)
  redirect(next)
}

export async function logout() {
  const supabase = await supabaseServer()
  await supabase.auth.signOut({ scope: 'local' })
  redirect('/entrar')
}
