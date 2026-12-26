import type { Metadata } from 'next'
import { Page } from '@/components/ui'
import { deliveryView } from '@/features/delivery/delivery'
import { onlineEnabled } from '@/features/online-payment/mercado-pago'
import { Menu } from './menu'

export const metadata: Metadata = { title: 'Delivery', robots: { index: false } }

export default async function Delivery({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  const view = await deliveryView(code)
  if (!view) return <Page title="Este endereço não vale mais"><p>Peça o link atual ao estabelecimento.</p></Page>
  return <Menu code={code} view={{ ...view, online: view.online && onlineEnabled() }} />
}
