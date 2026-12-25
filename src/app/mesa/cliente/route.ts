import { NextResponse, type NextRequest } from 'next/server'
import { identify } from '@/features/customer/session'
import { isOwnJson } from '@/features/same-origin'

export async function POST(request: NextRequest) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const text = await request.text()
  if (text.length > 1000) return new NextResponse(null, { status: 413 })
  let body: unknown = null
  try { body = JSON.parse(text) } catch { /* cai em 'invalid' */ }
  return NextResponse.json({ result: await identify(body) }, { headers: { 'Cache-Control': 'no-store' } })
}
