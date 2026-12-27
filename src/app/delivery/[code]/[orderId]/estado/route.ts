import { after, NextResponse, type NextRequest } from 'next/server'
import { deliveryHash, track, trackFeed } from '@/features/delivery/delivery'
import { reconcile } from '@/features/online-payment/charges'
import { notify } from '@/features/push/push'

export async function GET(_: NextRequest, { params }: { params: Promise<{ code: string; orderId: string }> }) {
  const { code, orderId } = await params
  const found = await track(code, orderId)
  if (!found) return new NextResponse(null, { status: 404 })
  const hash = await deliveryHash()
  // Mesmo sem cobrança na tela: a que ficou sem resposta não aparece nela. O banco espaça as consultas.
  if (hash) after(() => reconcile({ hash }).then(() => notify({ hash })))
  return NextResponse.json(trackFeed(found), { headers: { 'Cache-Control': 'no-store' } })
}
