import { after, NextResponse, type NextRequest } from 'next/server'
import { callWaiter, currentHash } from '@/features/customer/session'
import { isOwnJson } from '@/features/same-origin'
import { notify } from '@/features/push/push'

export async function POST(request: NextRequest) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const body = (await request.json().catch(() => null)) as { on?: unknown } | null
  const response = NextResponse.json({ result: await callWaiter(body?.on !== false) }, { headers: { 'Cache-Control': 'no-store' } })
  const who = await currentHash()
  if (who) after(() => notify({ hash: who }))
  return response
}
