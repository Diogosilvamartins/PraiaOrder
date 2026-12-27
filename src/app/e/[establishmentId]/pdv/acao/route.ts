import { after, NextResponse, type NextRequest } from 'next/server'
import { sessionUser } from '@/auth/session-check'
import { pdvAct } from '@/features/pdv/pdv'
import { isOwnJson } from '@/features/same-origin'
import { notify } from '@/features/push/push'

/** Rota e não server action, como em `/acao`: uma venda sem resposta não pode travar a próxima. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ establishmentId: string }> }) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const user = await sessionUser(request.headers)
  if (!user) return new NextResponse(null, { status: 401 })
  const text = await request.text()
  if (text.length > 20_000) return new NextResponse(null, { status: 413 })
  let body: unknown = null
  try { body = JSON.parse(text) } catch { /* cai em 'invalid' */ }
  const { establishmentId } = await params
  const result = await pdvAct(user.id, establishmentId, body)
  after(() => notify({ establishmentId }))
  return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
}
