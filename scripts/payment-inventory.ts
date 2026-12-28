// Inventário das cobranças anteriores à correção: quantidade e valor por grupo e estabelecimento (RF-36).
// Só lê, numa transação somente leitura, e não mostra nome, mesa nem WhatsApp.
//   MIGRATION_DATABASE_URL=... pnpm payments:inventory
// Em produção, só responsável autorizado executa.
import postgres from 'postgres'
import { formatPrice } from '../src/features/money.ts'
import { LEGACY_GROUPS, type LegacyGroup } from '../src/features/online-payment/legacy-groups.ts'

const url = process.env.MIGRATION_DATABASE_URL
if (!url) {
  console.error('Defina MIGRATION_DATABASE_URL (conexão direta do dono do banco).')
  process.exit(1)
}
const remote = !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)
if (remote && new URL(url).searchParams.get('sslmode') !== 'verify-full') {
  console.error('Para um banco remoto, termine a URL com ?sslmode=verify-full.')
  process.exit(1)
}

const sql = postgres(url, { max: 1, onnotice: () => {} })
try {
  const lines = await sql.begin('isolation level repeatable read read only', (tx) =>
    tx`select establishment_id, grp, quantity, cents from private.legacy_inventory()`)
  if (lines.length === 0) console.log('Nenhuma cobrança antiga a conferir.')
  for (const line of lines) {
    console.log([line.establishment_id, LEGACY_GROUPS[line.grp as LegacyGroup].padEnd(44), String(line.quantity).padStart(6),
      formatPrice(Number(line.cents)).padStart(16)].join('  '))
  }
} finally {
  await sql.end()
}
