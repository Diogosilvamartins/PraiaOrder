import 'server-only'
import { auth } from './server'

const IDLE_MS = 8 * 60 * 60 * 1000
const TOUCH_MS = 5 * 60 * 1000

/**
 * Usuário da sessão, conferida no banco a cada chamada. Parada há mais de 8 horas, é apagada.
 * `touch: false` é para consultas automáticas, que não contam como uso.
 */
export async function sessionUser(headers: Headers, { touch = true } = {}): Promise<{ id: string } | null> {
  const found = await auth().api.getSession({ headers })
  if (!found) return null
  const idle = Date.now() - new Date(found.session.updatedAt).getTime()
  if (idle > TOUCH_MS) {
    const { internalAdapter } = await auth().$context
    if (idle > IDLE_MS) {
      await internalAdapter.deleteSession(found.session.token)
      return null
    }
    if (touch) await internalAdapter.updateSession(found.session.token, { updatedAt: new Date() })
  }
  return { id: found.user.id }
}
