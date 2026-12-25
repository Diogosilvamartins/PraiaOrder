import 'server-only'
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { env } from '@/env'

let pool: PostgresJsDatabase | undefined

/** `prepare: false` porque o pooler do Neon trabalha por transação. */
export const getDb = (): PostgresJsDatabase =>
  (pool ??= drizzle(postgres(env().DATABASE_URL, { max: 5, prepare: false, idle_timeout: 20 })))
