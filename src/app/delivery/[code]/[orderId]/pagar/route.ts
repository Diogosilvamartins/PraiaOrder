import { after, NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { deliveryHash, isCode } from '@/features/delivery/delivery'
import { startPayment } from '@/features/online-payment/charges'
import { isOwnJson } from '@/features/same-origin'
import { notify } from '@/features/push/push'

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string; orderId: string }> }) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const { code, orderId } = await params
  const text = await request.text()
  let body: unknown = null
  if (text.length <= 1_000) try { body = JSON.parse(text) } catch { /* cai em 'invalid' */ }
  const hash = await deliveryHash()
  const known = hash && isCode(code) && z.uuid().safeParse(orderId).success
  const response = NextResponse.json(
    known ? await startPayment(hash, body, { id: orderId }) : { result: 'session' },
    { headers: { 'Cache-Control': 'no-store' } },
  )
  const who = hash
  if (who) after(() => notify({ hash: who }))
  return response
}
