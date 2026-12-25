'use server'
import { createClient } from '@supabase/supabase-js'
import { redirect } from 'next/navigation'
import { requireUser } from '@/auth/session'
import { toSignInResult } from '@/auth/sign-in'
import { supabaseServer } from '@/auth/supabase'
import { env } from '@/env'
import { changeOwnPassword } from '@/features/auth/change-password'

export async function changePassword(form: FormData) {
  const user = await requireUser()
  const supabase = await supabaseServer()
  const result = await changeOwnPassword(
    { userId: user.id, current: form.get('current'), next: form.get('next') },
    {
      // Cliente descartável, para conferir a senha sem trocar a sessão em uso.
      verify: async (email, password) => {
        const probe = createClient(env().SUPABASE_URL, env().SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
        const { error } = await probe.auth.signInWithPassword({ email, password })
        if (!error) await probe.auth.signOut({ scope: 'local' })
        return toSignInResult(error)
      },
      update: async (password) => !(await supabase.auth.updateUser({ password })).error,
    },
  )
  redirect(`/senha?m=${result}`)
}
