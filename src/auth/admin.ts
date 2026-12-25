import 'server-only'
import { createClient } from '@supabase/supabase-js'
import { env } from '@/env'

/** Cliente com a chave de serviço, que ignora o RLS. Só para criar, redefinir e apagar contas. */
export const authAdmin = () =>
  createClient(env().SUPABASE_URL, env().SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  }).auth.admin
