import Link from 'next/link'
import { Page } from '@/components/ui'
import { formatPrice } from '@/features/money'
import { recentOrders } from '@/features/orders/list'
import { STATUS_LABELS } from '@/features/orders/status'
import { pageContext } from '../page-context'

export default async function Orders({ params }: { params: Promise<{ establishmentId: string }> }) {
  const { user, place } = await pageContext(params)
  const orders = await recentOrders(user.id, place.id)
  return (
    <Page title="Pedidos">
      <a className="block min-h-12 rounded-lg border-2 border-black p-3 text-center font-bold" href={`/e/${place.id}/pedidos`}>Atualizar</a>
      {orders.length === 0 && <p>Nenhum pedido ainda.</p>}
      <ul className="space-y-3">
        {orders.map((order) => (
          <li key={order.id} data-testid={`order-${order.number}`} className="space-y-1 rounded-lg border-2 border-black p-3">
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
      <Link className="underline" href={`/e/${place.id}`}>Voltar</Link>
    </Page>
  )
}
