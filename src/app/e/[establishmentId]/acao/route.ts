import { after, NextResponse, type NextRequest } from 'next/server'
import { sessionUser } from '@/auth/session-check'
import { isOwnJson } from '@/features/same-origin'
import { act } from '@/features/service/staff'
import { notify } from '@/features/push/push'

/** Rota e não server action: o Next enfileira ações, e um toque sem resposta travaria os próximos. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ establishmentId: string }> }) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const user = await sessionUser(request.headers)
  if (!user) return new NextResponse(null, { status: 401 })
  const text = await request.text()
  let body: unknown = null
  if (text.length <= 5_000) try { body = JSON.parse(text) } catch { /* cai em 'bad' */ }
  const result = await act(user.id, body)
  const { establishmentId } = await params
  // Cozinha marcou pronto, por exemplo: o garçom é avisado.
  after(() => notify({ establishmentId }))
  return NextResponse.json({ result }, { headers: { 'Cache-Control': 'no-store' } })
}
