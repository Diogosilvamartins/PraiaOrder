import { Notice, Page } from '@/components/ui'
import { customerView } from '@/features/customer/session'
import { formatPrice } from '@/features/money'
import { STATUS_LABELS } from '@/features/orders/status'
import { Ordering } from './ordering'
import { Refresh } from './refresh'

export default async function Table({ searchParams }: { searchParams: Promise<{ qr?: string }> }) {
  const view = await customerView()
  const { qr } = await searchParams
  if (qr === 'ocupado') {
    return <Page title="Muita gente agora"><p>Este local recebeu muitos acessos seguidos. Chame o garçom.</p></Page>
  }
  if (qr || !view) {
    return (
      <Page title="Leia o QR de novo">
        <p>Aponte a câmera para o código da sua mesa ou guarda-sol. Se não funcionar, chame o garçom.</p>
      </Page>
    )
  }
  return (
    <Page title={view.establishment}>
      <p className="font-bold">{view.spot}</p>
      {view.orders.length > 0 && (
        <section aria-labelledby="orders" className="space-y-3">
          <h2 id="orders" className="text-xl font-bold">Seus pedidos</h2>
          <ul className="space-y-2">
            {view.orders.map((order) => (
              <li key={order.id} className="rounded-lg border-2 border-black p-3">
                <p className="font-bold">Pedido {order.number}: {STATUS_LABELS[order.status]}</p>
                <p>{order.items.map((item) => `${item.quantity}x ${item.name}`).join(', ')}</p>
                <p>{formatPrice(order.totalCents)}</p>
              </li>
            ))}
          </ul>
          <Refresh />
        </section>
      )}
      {view.menu.length === 0
        ? <Notice message="O cardápio ainda está vazio. Chame o garçom." />
        : <Ordering spotId={view.spotId} sessionId={view.sessionId} menu={view.menu} />}
    </Page>
  )
}
