import { NextResponse, type NextRequest } from 'next/server'
import { requireUser } from '@/auth/session'
import { env } from '@/env'
import { saveAccount } from '@/features/online-payment/account'
import { exchangeCode, onlineEnabled } from '@/features/online-payment/mercado-pago'
import { memberContext } from '@/features/team/queries'

/** Volta do Mercado Pago. Só vale com o mesmo `state` guardado no cookie deste navegador. */
export async function GET(request: NextRequest) {
  const user = await requireUser()
  const [state, verifier, establishmentId] = request.cookies.get('praia_mp')?.value.split('.') ?? []
  const query = request.nextUrl.searchParams
  const code = query.get('code')
  const back = (path: string) => {
    const response = NextResponse.redirect(new URL(path, env().APP_URL))
    response.cookies.set('praia_mp', '', { path: '/mercado-pago', maxAge: 0 })
    response.headers.set('Cache-Control', 'no-store')
    // O endereço desta página leva o código; não pode ir para a próxima.
    response.headers.set('Referrer-Policy', 'no-referrer')
    return response
  }
  if (!onlineEnabled() || !state || !verifier || !establishmentId || query.get('state') !== state) return back('/')
  // Confere que ainda é da equipe antes de gastar o código; quem decide se é dono é o banco.
  await memberContext(user.id, establishmentId)
  let result: string = 'mp_failed'
  if (code) {
    try {
      const saved = await saveAccount(user.id, establishmentId, await exchangeCode(code, verifier))
      result = saved === 'ok' ? 'mp_ok' : saved
    } catch (error) {
      console.error('Conexão com o Mercado Pago falhou', establishmentId, error instanceof Error ? error.message : '')
    }
  }
  return back(`/e/${establishmentId}/configuracoes?aba=pagamentos&m=${result}`)
}
