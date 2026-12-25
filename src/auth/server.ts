import 'server-only'
import { betterAuth } from 'better-auth'
import { nextCookies } from 'better-auth/next-js'
import { username } from 'better-auth/plugins'
import { Pool } from 'pg'
import { env } from '@/env'

export const COOKIE_PREFIX = 'praia'
/** A sessão dura no máximo 24 horas. O limite de 8 horas sem uso está em `session-check.ts`. */
export const SESSION_MAX_SECONDS = 24 * 60 * 60

// Não existe rota /api/auth: o Better Auth só é chamado pelo servidor, então não há endpoint
// público de login, cadastro ou redefinição para atacar.
/** Sem este `on('error')`, uma conexão ociosa derrubada pelo pooler encerra o processo. */
const connect = () => {
  const pool = new Pool({ connectionString: env().AUTH_DATABASE_URL, max: 5 })
  pool.on('error', (error) => console.error('Conexão do Auth caiu', error.message))
  return pool
}

const create = () =>
  betterAuth({
    baseURL: env().APP_URL,
    secret: env().BETTER_AUTH_SECRET,
    database: connect(),
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 10 },
    session: { expiresIn: SESSION_MAX_SECONDS, disableSessionRefresh: true },
    advanced: {
      cookiePrefix: COOKIE_PREFIX,
      useSecureCookies: env().APP_URL.startsWith('https://'),
      database: { generateId: 'uuid' },
    },
    telemetry: { enabled: false },
    // `nextCookies` precisa ser o último plugin.
    plugins: [username({ usernameValidator: (name) => /^[a-z0-9._-]+$/i.test(name) }), nextCookies()],
  })

let instance: ReturnType<typeof create> | undefined
export const auth = () => (instance ??= create())
