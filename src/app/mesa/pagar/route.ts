import { NextResponse, type NextRequest } from 'next/server'
import { currentHash } from '@/features/customer/session'
import { startPayment } from '@/features/online-payment/charges'
import { isOwnJson } from '@/features/same-origin'

export async function POST(request: NextRequest) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const text = await request.text()
  let body: unknown = null
  if (text.length <= 1_000) try { body = JSON.parse(text) } catch { /* cai em 'invalid' */ }
  const hash = await currentHash()
  return NextResponse.json(hash ? await startPayment(hash, body) : { result: 'session' }, { headers: { 'Cache-Control': 'no-store' } })
}
