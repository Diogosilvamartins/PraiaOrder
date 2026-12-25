import 'server-only'
import { getCloudflareContext } from '@opennextjs/cloudflare'
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

type Db = PostgresJsDatabase

type Worker = { env: { HYPERDRIVE?: { connectionString: string } }; ctx: object }

/** Contexto do Worker, ou nada quando roda em Node. */
function worker(): Worker | undefined {
  try {
    const context = getCloudflareContext() as unknown as Worker
    return context.ctx && typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers' ? context : undefined
  } catch {
    return undefined
  }
}

const connect = (url: string, max: number): Db => drizzle(postgres(url, { max, prepare: false }))

let pool: Db | undefined
const perRequest = new WeakMap<object, Db>()

export function getDb(): Db {
  const context = worker()
  // Na Cloudflare a conexão vem do Hyperdrive; sem ele (teste local), de DATABASE_URL.
  const url = context?.env.HYPERDRIVE?.connectionString ?? process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL ausente')
  if (!context) return (pool ??= connect(url, 5))
  // Workers não permite reaproveitar um socket entre requisições; o pool é do Hyperdrive.
  let db = perRequest.get(context.ctx)
  if (!db) perRequest.set(context.ctx, (db = connect(url, 5)))
  return db
}
