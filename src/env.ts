import { z } from 'zod'

const schema = z.object({
  SUPABASE_URL: z.url(),
  SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  // Obrigatória só fora da Cloudflare; lá a conexão vem do Hyperdrive (ver db/client.ts).
  DATABASE_URL: z.url().optional(),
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
