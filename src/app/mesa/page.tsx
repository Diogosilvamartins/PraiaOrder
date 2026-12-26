import { EstablishmentHeader } from '@/components/establishment-header'
import { RefreshButton } from '@/components/refresh-button'
import { Contact } from '@/components/contact'
import { Badge, Notice, Page } from '@/components/ui'
import { customerFeed, customerTab, customerView, justPaid } from '@/features/customer/session'
import { formatPrice } from '@/features/money'
import { onlineEnabled } from '@/features/online-payment/mercado-pago'
import { STATUS_LABELS, STATUS_TONES } from '@/features/orders/status'
import { openingLabel } from '@/features/settings/hours'
import { Bill } from './bill'
import { CancelOrder } from './cancel'
import { Identify } from './identify'
import { Ordering } from './ordering'
import { Waiter } from './waiter'

export default async function Table({ searchParams }: { searchParams: Promise<{ qr?: string }> }) {
  // Primeiro o prazo de aprovação, depois a leitura.
  const feed = await customerFeed()
  const [view, tab] = await Promise.all([customerView(), customerTab()])
  const { qr } = await searchParams
  if (qr === 'ocupado') {
    return <Page title="Muita gente agora"><p>Este local recebeu muitos acessos seguidos. Chame o garçom.</p></Page>
  }
  if (!qr && !view && await justPaid()) {
    return <Page title="Conta paga"><p>Obrigado! Para pedir mais alguma coisa, leia o QR de novo.</p></Page>
  }
  if (qr || !view) {
    return (
      <Page title="Leia o QR de novo">
        <p>Aponte a câmera para o código da sua mesa. Se não funcionar, chame o garçom.</p>
      </Page>
    )
  }
  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4 pb-32 md:p-6 md:pb-32">
      <EstablishmentHeader about={view.about}><p className="mt-1 text-xl font-semibold text-brand-soft">{view.spot}</p></EstablishmentHeader>
      {view.open && view.about.prepMinutes > 0 && <p className="font-semibold">Tempo médio de preparo: {view.about.prepMinutes} minutos.</p>}
      {!view.open && <Notice message={`Fechado para pedidos agora.${view.opens ? ` Abre ${openingLabel(view.opens)}.` : ''}`} />}
      <Waiter calling={feed?.calling ?? false} />
      {view.orders.length > 0 && (
        <section aria-labelledby="orders" className="space-y-4">
          <h2 id="orders" className="text-2xl font-bold">Seus pedidos</h2>
          <ul className="grid gap-4 md:grid-cols-2">
            {view.orders.map((order) => (
              <li key={order.id} className="card space-y-2">
                <p className="flex flex-wrap items-center justify-between gap-2">
                  <span className="sr-only">Pedido {order.number}: {STATUS_LABELS[order.status]}</span>
                  <span aria-hidden="true" className="font-display text-xl font-bold">Pedido {order.number}</span>
                  <span aria-hidden="true"><Badge tone={STATUS_TONES[order.status]}>{STATUS_LABELS[order.status]}</Badge></span>
                </p>
                <p>{order.items.map((item) => `${item.quantity}x ${item.name}`).join(', ')}</p>
                <p className="font-bold text-price">{formatPrice(order.totalCents)}</p>
                <CancelOrder orderId={order.id} number={order.number} status={order.status} request={order.cancel} url="/mesa/cancelar" />
              </li>
            ))}
          </ul>
          <RefreshButton>Atualizar situação</RefreshButton>
        </section>
      )}
      {tab && tab.total > 0 && <Bill tab={{ ...tab, pix: tab.pix && onlineEnabled() }} />}
      {!view.identified ? <Identify /> : view.menu.length === 0
        ? <Notice message="O cardápio ainda está vazio. Chame o garçom." />
        : (
          <Ordering
            spotId={view.spotId} sessionId={view.sessionId} menu={view.menu} closed={!view.open}
          />
        )}
      <Contact about={view.about} />
    </main>
  )
}
