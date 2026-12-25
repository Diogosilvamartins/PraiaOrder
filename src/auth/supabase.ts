import 'server-only'
import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
import { env } from '@/env'

export const COOKIE_OPTIONS = {
  httpOnly: true, sameSite: 'lax' as const, path: '/', secure: process.env.APP_URL?.startsWith('https://') ?? true,
}

/** Só roda no servidor: a chave anônima e o token nunca vão para o navegador. */
export async function supabaseServer() {
  const store = await cookies()
  return createServerClient(env().SUPABASE_URL, env().SUPABASE_ANON_KEY, {
    cookieOptions: COOKIE_OPTIONS,
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          list.forEach(({ name, value, options }) => store.set(name, value, options))
        } catch {
          // Componentes de servidor não escrevem cookie; o middleware renova a sessão.
        }
      },
    },
  })
}
