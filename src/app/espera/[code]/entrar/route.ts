import { after, NextResponse, type NextRequest } from 'next/server'
import { env } from '@/env'
import { hashToken, newToken } from '@/features/customer/session'
import { joinQueue, QUEUE_COOKIE } from '@/features/queue/queue'
import { isOwnJson } from '@/features/same-origin'
import { notify } from '@/features/push/push'

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const text = await request.text()
  if (text.length > 1000) return new NextResponse(null, { status: 413 })
  let body: unknown = null
  try { body = JSON.parse(text) } catch { /* cai em 'invalid' */ }
  const token = newToken()
  const result = await joinQueue((await params).code, body, token)
  const response = NextResponse.json({ result }, { headers: { 'Cache-Control': 'no-store' } })
  if (result === 'ok') {
    after(() => notify({ hash: hashToken(token) }))
    response.cookies.set(QUEUE_COOKIE, token, {
      httpOnly: true, sameSite: 'lax', secure: env().APP_URL.startsWith('https:'), path: '/espera', maxAge: 24 * 60 * 60,
    })
  }
  return response
}
