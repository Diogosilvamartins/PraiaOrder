import { can } from '@/auth/permissions'
import { ActionButton } from '@/components/action-button'
import { PanelPage } from '@/components/panel'
import { RefreshButton } from '@/components/refresh-button'
import { orderBoard } from '@/features/orders/list'
import { openCalls, staffFeed } from '@/features/service/staff'
import { pageContext } from '../page-context'
import { OrderBoard } from './board'

export default async function Orders({ params }: { params: Promise<{ establishmentId: string }> }) {
  const { user, place } = await pageContext(params, 'orders.view')
  // Primeiro o prazo de aprovação, depois a leitura.
  await staffFeed(user.id, place.id)
  const [orders, calls] = await Promise.all([orderBoard(user.id, place.id), openCalls(user.id, place.id)])
  return (
    <PanelPage title="Pedidos" subtitle="Toque em um pedido para ver os detalhes" actions={<RefreshButton>Atualizar</RefreshButton>}>
      {calls.length > 0 && (
        <section aria-label="Chamadas do garçom">
          <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {calls.map((call) => (
              <li key={call.id} className="card space-y-3 border-2 border-warn!">
                <p className="font-display text-xl font-bold">{call.spot_name} está chamando</p>
                <p className="text-muted">Desde {call.time}</p>
                {can(place.role, 'orders.decide') && <ActionButton establishmentId={place.id} body={{ kind: 'resolve', id: call.id }}>Atendido</ActionButton>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <OrderBoard establishmentId={place.id} role={place.role} orders={orders} />
    </PanelPage>
  )
}
