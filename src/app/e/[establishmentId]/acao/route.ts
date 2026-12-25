import { NextResponse, type NextRequest } from 'next/server'
import { sessionUser } from '@/auth/session-check'
import { isOwnJson } from '@/features/same-origin'
import { act } from '@/features/service/staff'

/** Rota e não server action: o Next enfileira ações, e um toque sem resposta travaria os próximos. */
export async function POST(request: NextRequest) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const user = await sessionUser(request.headers)
  if (!user) return new NextResponse(null, { status: 401 })
  const text = await request.text()
  let body: unknown = null
  if (text.length <= 1_000) try { body = JSON.parse(text) } catch { /* cai em 'bad' */ }
  return NextResponse.json({ result: await act(user.id, body) }, { headers: { 'Cache-Control': 'no-store' } })
}
