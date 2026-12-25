import { NextResponse, type NextRequest } from 'next/server'
import { placeOrder } from '@/features/customer/session'

/** Envio do pedido. A sessão vem do cookie; só aceita JSON vindo da própria página. */
export async function POST(request: NextRequest) {
  const origin = request.headers.get('origin')
  const sameOrigin = origin !== null && URL.canParse(origin) && new URL(origin).host === request.headers.get('host')
  if (!sameOrigin || !request.headers.get('content-type')?.startsWith('application/json')) {
    return new NextResponse(null, { status: 403 })
  }
  const text = await request.text()
  if (text.length > 20_000) return new NextResponse(null, { status: 413 })
  let body: unknown = null
  try { body = JSON.parse(text) } catch { /* cai em 'invalid' */ }
  return NextResponse.json(await placeOrder(body), { headers: { 'Cache-Control': 'no-store' } })
}
