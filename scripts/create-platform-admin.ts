// Cria o primeiro admin da plataforma. Roda uma vez, na máquina de quem opera.
// A senha vem de variável de ambiente para não ficar no histórico do terminal.
//   ADMIN_USERNAME=... ADMIN_PASSWORD=... MIGRATION_DATABASE_URL=... node scripts/create-platform-admin.ts
import { hashPassword } from 'better-auth/crypto'
import postgres from 'postgres'
import { parsePassword, parseUsername, usernameToEmail } from '../src/auth/username.ts'

const username = parseUsername(process.env.ADMIN_USERNAME)
const password = parsePassword(process.env.ADMIN_PASSWORD, username ?? undefined)
const url = process.env.MIGRATION_DATABASE_URL
if (!username || !password || !url) {
  console.error('Defina ADMIN_USERNAME, ADMIN_PASSWORD (10+) e MIGRATION_DATABASE_URL.')
  process.exit(1)
}

const hash = await hashPassword(password)
const remote = !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)
if (remote && new URL(url).searchParams.get('sslmode') !== 'verify-full') {
  console.error('Para um banco remoto, termine a URL com ?sslmode=verify-full.')
  process.exit(1)
}
const sql = postgres(url, { max: 1 })
try {
  await sql.begin(async (tx) => {
    const [user] = await tx`
      insert into auth."user" (name, email, "emailVerified", username, "displayUsername")
      values (${username}, ${usernameToEmail(username)}, true, ${username}, ${username}) returning id`
    await tx`insert into auth.account ("userId", "accountId", "providerId", password)
      values (${user.id}, ${user.id}::text, 'credential', ${hash})`
    await tx`insert into public.platform_admins (user_id) values (${user.id})`
  })
  console.log(`Admin da plataforma criado: ${username}`)
} catch (error) {
  console.error('Não foi possível criar a conta:', (error as Error).message)
  process.exitCode = 1
}
await sql.end()
