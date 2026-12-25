import { PanelPage } from '@/components/panel'
import { formatPrice } from '@/features/money'
import { recentOrders } from '@/features/orders/list'
import { STATUS_LABELS } from '@/features/orders/status'
import { pageContext } from '../page-context'

export default async function Orders({ params }: { params: Promise<{ establishmentId: string }> }) {
  const { user, place } = await pageContext(params)
  const orders = await recentOrders(user.id, place.id)
  return (
    <PanelPage title="Pedidos" subtitle="Os 50 mais recentes">
      <a className="inline-flex min-h-12 items-center rounded-xl bg-(--brand) px-6 font-bold text-white" href={`/e/${place.id}/pedidos`}>Atualizar</a>
      {orders.length === 0 && <p>Nenhum pedido ainda.</p>}
      <ul className="grid items-start gap-5 md:grid-cols-2 xl:grid-cols-3">
        {orders.map((order) => (
          <li key={order.id} data-testid={`order-${order.number}`} className="card space-y-1">
            <p className="font-bold">Pedido {order.number}, {order.spot_name}</p>
            <p>{order.time}. {STATUS_LABELS[order.status]}</p>
            <ul>
              {order.items.map((item) => (
                <li key={item.id}>{item.quantity}x {item.product_name}{item.options.length > 0 && ` (${item.options.map((o) => o.name).join(', ')})`}</li>
              ))}
            </ul>
            {order.note && <p className="font-semibold">Observação: {order.note}</p>}
            <p className="font-bold">{formatPrice(order.total_cents)}</p>
          </li>
        ))}
      </ul>
    </PanelPage>
  )
}
