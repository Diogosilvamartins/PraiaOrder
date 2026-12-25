import { createHash, randomBytes } from 'node:crypto'
import { NextResponse, type NextRequest } from 'next/server'
import { can } from '@/auth/permissions'
import { requireUser } from '@/auth/session'
import { env } from '@/env'
import { authorizationUrl, onlineEnabled } from '@/features/online-payment/mercado-pago'
import { memberContext } from '@/features/team/queries'

/** Leva o dono ao Mercado Pago. O cookie amarra a volta a este navegador e a este lugar. */
export async function GET(request: NextRequest) {
  const user = await requireUser()
  const place = await memberContext(user.id, request.nextUrl.searchParams.get('e') ?? '')
  if (!onlineEnabled() || !can(place.role, 'settings.update')) return new NextResponse(null, { status: 404 })
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(48).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const response = NextResponse.redirect(authorizationUrl(state, challenge))
  response.cookies.set('praia_mp', `${state}.${verifier}.${place.id}`, {
    httpOnly: true, sameSite: 'lax', secure: env().APP_URL.startsWith('https:'), path: '/mercado-pago', maxAge: 600,
  })
  response.headers.set('Cache-Control', 'no-store')
  return response
}
