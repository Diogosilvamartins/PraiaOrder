import { cookies } from 'next/headers'
import { after, NextResponse, type NextRequest } from 'next/server'
import { env } from '@/env'
import { hashToken, newToken } from '@/features/customer/session'
import { DELIVERY_COOKIE, placeDelivery } from '@/features/delivery/delivery'
import { isOwnJson } from '@/features/same-origin'
import { notify } from '@/features/push/push'

/** O primeiro pedido cria a sessão deste aparelho; os próximos renovam o prazo dela. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const text = await request.text()
  if (text.length > 20_000) return new NextResponse(null, { status: 413 })
  let body: unknown = null
  try { body = JSON.parse(text) } catch { /* cai em 'invalid' */ }
  const { code } = await params
  const token = (await cookies()).get(DELIVERY_COOKIE)?.value ?? newToken()
  const result = await placeDelivery(code, body, token)
  const response = NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
  if ('id' in result) {
    after(() => notify({ hash: hashToken(token) }))
    response.cookies.set(DELIVERY_COOKIE, token, {
      httpOnly: true, sameSite: 'lax', secure: env().APP_URL.startsWith('https:'), path: `/delivery/${code}`, maxAge: 24 * 60 * 60,
    })
  }
  return response
}
