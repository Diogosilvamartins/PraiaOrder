import { NextResponse, type NextRequest } from 'next/server'
import { sessionUser } from '@/auth/session-check'
import { staffFeed } from '@/features/service/staff'

export async function GET(request: NextRequest, { params }: { params: Promise<{ establishmentId: string }> }) {
  // Consultar sozinho não renova a sessão: tela esquecida aberta continua expirando.
  const user = await sessionUser(request.headers, { touch: false })
  if (!user) return new NextResponse(null, { status: 401 })
  const feed = await staffFeed(user.id, (await params).establishmentId)
  if (!feed) return new NextResponse(null, { status: 404 })
  return NextResponse.json(feed, { headers: { 'Cache-Control': 'no-store' } })
}
