import { after, NextResponse, type NextRequest } from 'next/server'
import { sessionUser } from '@/auth/session-check'
import { moneyAct } from '@/features/online-payment/resolve'
import { notify } from '@/features/push/push'
import { isOwnJson } from '@/features/same-origin'

/** Rota e não server action, como em `/acao`: uma consulta demorada não pode travar o próximo toque. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ establishmentId: string }> }) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const user = await sessionUser(request.headers)
  if (!user) return new NextResponse(null, { status: 401 })
  const text = await request.text()
  let body: unknown = null
  if (text.length <= 5_000) try { body = JSON.parse(text) } catch { /* cai em 'bad' */ }
  const { establishmentId } = await params
  const result = await moneyAct(user.id, establishmentId, body)
  // Um pagamento confirmado pode ter fechado a comanda.
  if (result.result === 'ok' || result.result === 'paid') after(() => notify({ establishmentId }))
  return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
}
