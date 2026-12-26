import type { Metadata } from 'next'
import Link from 'next/link'
import { Page } from '@/components/ui'
import { track, trackFeed } from '@/features/delivery/delivery'
import { onlineEnabled } from '@/features/online-payment/mercado-pago'
import { Tracking } from './tracking'

export const metadata: Metadata = { title: 'Acompanhe seu pedido', robots: { index: false } }

export default async function TrackOrder({ params }: { params: Promise<{ code: string; orderId: string }> }) {
  const { code, orderId } = await params
  const order = await track(code, orderId)
  if (!order) {
    return (
      <Page title="Pedido não encontrado">
        <p>O acompanhamento só abre no aparelho que fez o pedido, por até um dia.</p>
        <p><Link className="inline-flex min-h-12 items-center font-bold text-brand underline" href={`/delivery/${code}`}>Ver o cardápio</Link></p>
      </Page>
    )
  }
  const now = new Intl.DateTimeFormat('pt-BR', { timeStyle: 'short', timeZone: 'America/Bahia' }).format(new Date())
  return <Tracking code={code} order={{ ...order, online: order.online && onlineEnabled() }} feed={trackFeed(order)} updated={now} />
}
