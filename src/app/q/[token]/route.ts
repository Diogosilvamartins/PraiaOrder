import { NextResponse, type NextRequest } from 'next/server'
import { env } from '@/env'
import { COOKIE, newToken, openSession } from '@/features/customer/session'

/** Endereço impresso no QR. Abre a sessão do cliente e leva para o cardápio sem o código na URL. */
export async function GET(_: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const token = newToken()
  const result = await openSession((await params).token, token)
  const response = NextResponse.redirect(new URL(!result ? '/mesa?qr=invalido' : result === 'busy' ? '/mesa?qr=ocupado' : '/mesa', env().APP_URL), 303)
  response.headers.set('Cache-Control', 'no-store')
  if (result === 'new') {
    response.cookies.set(COOKIE, token, {
      httpOnly: true, sameSite: 'lax', secure: env().APP_URL.startsWith('https:'), path: '/', maxAge: 12 * 60 * 60,
    })
  }
  return response
}
