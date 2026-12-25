// Cria o primeiro admin da plataforma. Roda uma vez, na máquina de quem opera.
// A senha vem de variável de ambiente para não ficar no histórico do terminal.
//   ADMIN_USERNAME=... ADMIN_PASSWORD=... ROOT_DATABASE_URL=... node --env-file=.env scripts/create-platform-admin.ts
import { createClient } from '@supabase/supabase-js'
import postgres from 'postgres'
import { parsePassword, parseUsername, usernameToEmail } from '../src/auth/username.ts'

const username = parseUsername(process.env.ADMIN_USERNAME)
const password = parsePassword(process.env.ADMIN_PASSWORD)
const { ROOT_DATABASE_URL, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env
if (!username || !password || !ROOT_DATABASE_URL || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Defina ADMIN_USERNAME, ADMIN_PASSWORD (10+), ROOT_DATABASE_URL, SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY.')
  process.exit(1)
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
const { data, error } = await supabase.auth.admin.createUser({
  email: usernameToEmail(username), password, email_confirm: true,
})
if (error) {
  console.error('Não foi possível criar a conta:', error.message)
  process.exit(1)
}
const sql = postgres(ROOT_DATABASE_URL, { max: 1 })
await sql`insert into public.platform_admins (user_id) values (${data.user.id})`
await sql.end()
console.log(`Admin da plataforma criado: ${username}`)
