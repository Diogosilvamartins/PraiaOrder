import { after, NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { sessionUser } from '@/auth/session-check'
import { sees } from '@/auth/permissions'
import { startPdvPayment } from '@/features/online-payment/charges'
import { notify } from '@/features/push/push'
import { isOwnJson } from '@/features/same-origin'
import { memberContext } from '@/features/team/queries'

export async function POST(request: NextRequest, { params }: { params: Promise<{ establishmentId: string; sale: string }> }) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const user = await sessionUser(request.headers)
  if (!user) return new NextResponse(null, { status: 401 })
  const { establishmentId, sale } = await params
  if (!z.uuid().safeParse(establishmentId).success || !z.uuid().safeParse(sale).success) return new NextResponse(null, { status: 400 })
  const place = await memberContext(user.id, establishmentId)
  if (place.status !== 'active' || !sees(place, 'pdv.use')) return new NextResponse(null, { status: 403 })
  const text = await request.text()
  if (text.length > 1000) return new NextResponse(null, { status: 413 })
  let body: unknown
  try { body = JSON.parse(text) } catch { return NextResponse.json({ result: 'invalid' }) }
  const result = await startPdvPayment(user.id, establishmentId, sale, body)
  if (result.result === 'ok') after(() => notify({ establishmentId }))
  return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
}
