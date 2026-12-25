// Aplica as migrações de db/migrations que ainda faltam, com o usuário DONO do banco.
//   MIGRATION_DATABASE_URL=... node scripts/migrate.ts [--local]
// `--local` também define as senhas de desenvolvimento; nunca use em um banco de verdade.
import { readdirSync, readFileSync } from 'node:fs'
import postgres from 'postgres'

const url = process.env.MIGRATION_DATABASE_URL
if (!url) {
  console.error('Defina MIGRATION_DATABASE_URL (conexão direta do dono do banco).')
  process.exit(1)
}
const local = process.argv.includes('--local')
if (local && !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
  console.error('--local só pode ser usado com um banco local.')
  process.exit(1)
}

const remote = !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)
if (remote && new URL(url).searchParams.get('sslmode') !== 'verify-full') {
  console.error('Para um banco remoto, termine a URL com ?sslmode=verify-full.')
  process.exit(1)
}
const sql = postgres(url, { max: 1, onnotice: () => {} })
await sql`create schema if not exists ops`
await sql`create table if not exists ops.migrations (name text primary key, applied_at timestamptz not null default now())`
for (const name of readdirSync('db/migrations').filter((f) => f.endsWith('.sql')).sort()) {
  if ((await sql`select 1 from ops.migrations where name = ${name}`).length) continue
  await sql.begin(async (tx) => {
    await tx.unsafe(readFileSync(`db/migrations/${name}`, 'utf8'))
    await tx`insert into ops.migrations (name) values (${name})`
  })
  console.log(`Aplicada: ${name}`)
}
if (local) await sql.unsafe(readFileSync('db/local/passwords.sql', 'utf8'))
await sql.end()
