import { NextResponse, type NextRequest } from 'next/server'
import { askCancel } from '@/features/customer/session'
import { deliveryHash } from '@/features/delivery/delivery'
import { isOwnJson } from '@/features/same-origin'

export async function POST(request: NextRequest) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const text = await request.text()
  let body: unknown = null
  if (text.length <= 1_000) try { body = JSON.parse(text) } catch { /* cai em 'bad' */ }
  return NextResponse.json({ result: await askCancel(await deliveryHash(), body) }, { headers: { 'Cache-Control': 'no-store' } })
}
