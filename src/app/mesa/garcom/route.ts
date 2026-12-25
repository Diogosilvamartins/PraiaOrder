import { NextResponse, type NextRequest } from 'next/server'
import { callWaiter } from '@/features/customer/session'
import { isOwnJson } from '@/features/same-origin'

export async function POST(request: NextRequest) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  return NextResponse.json({ result: await callWaiter() }, { headers: { 'Cache-Control': 'no-store' } })
}
