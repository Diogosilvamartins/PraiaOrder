import 'server-only'
import { redirect } from 'next/navigation'
import { supabaseServer } from './supabase'

/** `getUser()` confirma o token no Auth. `getSession()` só lê o cookie e não serve para decidir acesso. */
export async function requireUser(): Promise<{ id: string }> {
  const supabase = await supabaseServer()
  const { data } = await supabase.auth.getUser()
  if (!data.user) redirect('/entrar')
  return { id: data.user.id }
}
