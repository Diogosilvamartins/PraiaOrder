import { z } from 'zod'

/** Fora da máquina local, só `verify-full` confere o certificado do banco (`require` não confere). */
const databaseUrl = z.url().refine((value) => {
  const url = URL.parse(value)
  return !!url && (['localhost', '127.0.0.1'].includes(url.hostname) || url.searchParams.get('sslmode') === 'verify-full')
})

const schema = z.object({
  /** Conexão da aplicação, com o papel app_server. */
  DATABASE_URL: databaseUrl,
  /** Conexão do Better Auth, com o papel auth_server. */
  AUTH_DATABASE_URL: databaseUrl,
  /** Assina os cookies de sessão. */
  BETTER_AUTH_SECRET: z.string().min(32),
  APP_URL: z.url(),
})

export type Env = z.infer<typeof schema>

/** O erro lista só os nomes das variáveis, nunca os valores. */
export function parseEnv(raw: Record<string, string | undefined>): Env {
  const result = schema.safeParse(raw)
  if (result.success) return result.data
  const names = [...new Set(result.error.issues.map((i) => String(i.path[0])))]
  throw new Error(`Variáveis de ambiente ausentes ou inválidas: ${names.join(', ')}`)
}

let cached: Env | undefined
export const env = (): Env => (cached ??= parseEnv(process.env))
