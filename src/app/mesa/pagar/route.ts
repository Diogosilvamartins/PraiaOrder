import { after, NextResponse, type NextRequest } from 'next/server'
import { currentHash } from '@/features/customer/session'
import { startPayment } from '@/features/online-payment/charges'
import { isOwnJson } from '@/features/same-origin'
import { notify } from '@/features/push/push'

export async function POST(request: NextRequest) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const text = await request.text()
  let body: unknown = null
  if (text.length <= 1_000) try { body = JSON.parse(text) } catch { /* cai em 'invalid' */ }
  const hash = await currentHash()
  const response = NextResponse.json(hash ? await startPayment(hash, body) : { result: 'session' }, { headers: { 'Cache-Control': 'no-store' } })
  const who = hash
  if (who) after(() => notify({ hash: who }))
  return response
}
