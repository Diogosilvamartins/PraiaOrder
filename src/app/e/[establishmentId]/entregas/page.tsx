import { notFound } from 'next/navigation'
import { PanelPage } from '@/components/panel'
import { deliveryBoard } from '@/features/delivery/board'
import { staffFeed } from '@/features/service/staff'
import { sees } from '@/auth/permissions'
import { pageContext } from '../page-context'
import { Deliveries } from './deliveries'

export default async function DeliveriesPage({ params }: { params: Promise<{ establishmentId: string }> }) {
  const { user, place } = await pageContext(params, 'delivery.work')
  await staffFeed(user.id, place.id)
  const board = await deliveryBoard(user.id, place.id)
  if (!board) notFound()
  return (
    <PanelPage title="Entregas" subtitle="Pedidos prontos para entregar">
      <Deliveries establishmentId={place.id} name={place.name} role={place.role} enabled={place.delivery_enabled} orders={sees(place, 'orders.view')} board={board} />
    </PanelPage>
  )
}
