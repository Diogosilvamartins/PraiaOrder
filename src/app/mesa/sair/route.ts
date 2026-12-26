import { NextResponse, type NextRequest } from 'next/server'
import { leaveTable } from '@/features/customer/session'
import { isOwnJson } from '@/features/same-origin'

export async function POST(request: NextRequest) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  await leaveTable()
  return NextResponse.json({ result: 'ok' }, { headers: { 'Cache-Control': 'no-store' } })
}
