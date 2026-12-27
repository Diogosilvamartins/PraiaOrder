import { after, NextResponse, type NextRequest } from 'next/server'
import { sessionUser } from '@/auth/session-check'
import { reconcile } from '@/features/online-payment/charges'
import { purgeOldPersonalData } from '@/features/privacy/purge'
import { staffFeed } from '@/features/service/staff'
import { notify } from '@/features/push/push'

export async function GET(request: NextRequest, { params }: { params: Promise<{ establishmentId: string }> }) {
  // Consultar sozinho não renova a sessão: tela esquecida aberta continua expirando.
  const user = await sessionUser(request.headers, { touch: false })
  if (!user) return new NextResponse(null, { status: 401 })
  const { establishmentId } = await params
  const feed = await staffFeed(user.id, establishmentId)
  if (!feed) return new NextResponse(null, { status: 404 })
  after(() => Promise.all([reconcile({ establishmentId }).then(() => notify({ establishmentId })), purgeOldPersonalData()]))
  return NextResponse.json(feed, { headers: { 'Cache-Control': 'no-store' } })
}
