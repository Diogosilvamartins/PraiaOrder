import { NextResponse, type NextRequest } from 'next/server'
import { sessionUser } from '@/auth/session-check'
import { publicKey, subscribe, unsubscribe } from '@/features/push/push'
import { isOwnJson } from '@/features/same-origin'

const noStore = { headers: { 'Cache-Control': 'no-store' } }

export async function GET(request: NextRequest) {
  if (!(await sessionUser(request.headers))) return new NextResponse(null, { status: 401 })
  return NextResponse.json({ key: await publicKey() }, noStore)
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ establishmentId: string }> }) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const user = await sessionUser(request.headers)
  if (!user) return new NextResponse(null, { status: 401 })
  const text = await request.text()
  if (text.length > 2_000) return new NextResponse(null, { status: 413 })
  let body: unknown = null
  try { body = JSON.parse(text) } catch { /* cai em 'bad' */ }
  return NextResponse.json({ result: await subscribe(user.id, (await params).establishmentId, body) }, noStore)
}

export async function DELETE(request: NextRequest) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const user = await sessionUser(request.headers)
  if (!user) return new NextResponse(null, { status: 401 })
  const body = (await request.json().catch(() => null)) as { endpoint?: unknown } | null
  if (typeof body?.endpoint !== 'string') return new NextResponse(null, { status: 400 })
  await unsubscribe(user.id, body.endpoint)
  return NextResponse.json({ result: 'ok' }, noStore)
}
