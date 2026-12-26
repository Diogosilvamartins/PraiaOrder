import { NextResponse, type NextRequest } from 'next/server'
import { sessionUser } from '@/auth/session-check'
import { savePosition } from '@/features/delivery/board'
import { isOwnJson } from '@/features/same-origin'

/** O celular do entregador manda sozinho a cada poucos segundos: não conta como uso da sessão. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ establishmentId: string }> }) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const user = await sessionUser(request.headers, { touch: false })
  if (!user) return new NextResponse(null, { status: 401 })
  const text = await request.text()
  let body: unknown = null
  if (text.length <= 500) try { body = JSON.parse(text) } catch { /* cai em 'bad' */ }
  return NextResponse.json({ result: await savePosition(user.id, (await params).establishmentId, body) }, { headers: { 'Cache-Control': 'no-store' } })
}
