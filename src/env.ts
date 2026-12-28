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
  /** Aplicação do Mercado Pago. Sem as duas, o Pix pelo celular fica desligado. */
  MP_CLIENT_ID: z.string().min(1).optional(),
  MP_CLIENT_SECRET: z.string().min(1).optional(),
  /** Segredo que assina os avisos do Mercado Pago. Sem ele, a rota dos avisos responde 401. */
  MP_WEBHOOK_SECRET: z.preprocess((value) => value || undefined, z.string().min(16).optional()),
  /** Segredo com que o agendador chama a conciliação. Sem ele, a rota responde 401. */
  CRON_SECRET: z.string().min(16).optional(),
  /** Intervalo de outro agendador, em minutos. Sem ele, vale o do agendamento do `vercel.json`. */
  RECONCILE_EVERY_MINUTES: z.coerce.number().int().positive().optional(),
  /** Só os testes trocam, por um servidor local que imita o Mercado Pago. */
  MP_API_URL: z.url().refine((v) => v === 'https://api.mercadopago.com' || URL.parse(v)?.hostname === '127.0.0.1').default('https://api.mercadopago.com'),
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
