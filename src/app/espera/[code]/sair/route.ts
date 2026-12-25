import { NextResponse, type NextRequest } from 'next/server'
import { leaveQueue } from '@/features/queue/queue'
import { isOwnJson } from '@/features/same-origin'

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  await leaveQueue((await params).code)
  return new NextResponse(null, { status: 204 })
}
