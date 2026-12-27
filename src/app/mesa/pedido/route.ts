import { after, NextResponse, type NextRequest } from 'next/server'
import { currentHash, placeOrder } from '@/features/customer/session'
import { isOwnJson } from '@/features/same-origin'
import { notify } from '@/features/push/push'

/** Envio do pedido. A sessão vem do cookie; só aceita JSON vindo da própria página. */
export async function POST(request: NextRequest) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const text = await request.text()
  if (text.length > 20_000) return new NextResponse(null, { status: 413 })
  let body: unknown = null
  try { body = JSON.parse(text) } catch { /* cai em 'invalid' */ }
  const response = NextResponse.json(await placeOrder(body), { headers: { 'Cache-Control': 'no-store' } })
  const who = await currentHash()
  if (who) after(() => notify({ hash: who }))
  return response
}
