import { NextResponse, type NextRequest } from 'next/server'
import { sessionUser } from '@/auth/session-check'
import { deliveryBoard } from '@/features/delivery/board'

/** Só as posições: o resto da tela muda pelas novidades, sem redesenhar tudo a cada passo do entregador. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ establishmentId: string }> }) {
  const user = await sessionUser(request.headers, { touch: false })
  if (!user) return new NextResponse(null, { status: 401 })
  const board = await deliveryBoard(user.id, (await params).establishmentId)
  if (!board) return new NextResponse(null, { status: 404 })
  const positions = Object.fromEntries(board.deliveries.flatMap((d) => (d.position ? [[d.id, d.position]] : [])))
  return NextResponse.json({ positions }, { headers: { 'Cache-Control': 'no-store' } })
}
