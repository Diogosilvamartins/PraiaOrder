import { AboutCard } from '@/components/about-card'
import { Contact } from '@/components/contact'
import { EventsStrip } from '@/components/events-strip'
import { Icon } from '@/components/icons'
import { Badge, Empty, Notice, Page } from '@/components/ui'
import { OfflineWorker } from '@/components/offline-worker'
import { customerFeed, customerReceipt, customerTab, customerView, justPaid } from '@/features/customer/session'
import { formatPrice } from '@/features/money'
import { onlineEnabled } from '@/features/online-payment/mercado-pago'
import { STATUS_LABELS, STATUS_TONES } from '@/features/orders/status'
import { openingLabel } from '@/features/settings/hours'
import { Bill } from './bill'
import { CancelOrder } from './cancel'
import { Identify } from './identify'
import { ReceiptCard } from './receipt'
import { OrderSteps } from './order-steps'
import { Screens } from './screens'
import { Waiter } from './waiter'

export default async function Table({ searchParams }: { searchParams: Promise<{ qr?: string }> }) {
  // Primeiro o prazo de aprovação, depois a leitura.
  const feed = await customerFeed()
  const [view, tab] = await Promise.all([customerView(), customerTab()])
  const { qr } = await searchParams
  if (qr === 'ocupado') {
    return <Page title="Muita gente agora"><p>Este local recebeu muitos acessos seguidos. Chame o garçom.</p></Page>
  }
  if (qr === 'saiu' && !view) {
    return <Page title="Você saiu da mesa"><p>Obrigado pela visita. Para voltar, leia o QR da mesa de novo.</p></Page>
  }
  if (!qr && !view && await justPaid()) {
    const receipt = await customerReceipt()
    return (
      <Page title="Conta paga">
        <p className="print:hidden">Obrigado! Para pedir mais alguma coisa, leia o QR de novo.</p>
        {receipt && <ReceiptCard receipt={receipt} />}
      </Page>
    )
  }
  if (qr || !view) {
    return (
      <Page title="Leia o QR de novo">
        <p>Aponte a câmera para o código da sua mesa. Se não funcionar, chame o garçom.</p>
      </Page>
    )
  }
  const due = tab ? Math.max(0, tab.total - tab.paid) : 0
  return (
    <>
      <OfflineWorker />
      <Screens
        title={view.about.name} spot={view.spot} view={{ spotId: view.spotId, sessionId: view.sessionId, menu: view.menu, orders: view.orders }}
        closed={!view.open} due={due} start={tab?.charge || tab?.attempt ? 'bill' : 'menu'}
        top={(
          <>
            {!view.open && <Notice message={`Fechado para pedidos agora.${view.opens ? ` Abre ${openingLabel(view.opens)}.` : ''}`} />}
            <Waiter calling={feed?.calling ?? false} />
          </>
        )}
        about={(
          <>
            <AboutCard about={view.about} />
            <EventsStrip events={view.about.events} />
            {view.open && view.about.prepMinutes > 0 && <p className="flex items-center gap-2 font-semibold"><Icon name="clock" className="size-5" />Preparo de uns {view.about.prepMinutes} minutos</p>}
          </>
        )}
        identify={view.identified ? null : <Identify />}
        orders={view.orders.length === 0 ? <Empty title="Nenhum pedido ainda"><p>Escolha no cardápio. A situação de cada pedido aparece aqui.</p></Empty> : (
          <section aria-labelledby="orders" className="space-y-4">
            <h2 id="orders" className="text-2xl font-bold">Seus pedidos</h2>
            <ul className="grid gap-4 md:grid-cols-2">
              {view.orders.map((order) => (
                <li key={order.id} className="card space-y-3">
                  <p className="flex flex-wrap items-center justify-between gap-2">
                    <span className="sr-only">Pedido {order.number}: {STATUS_LABELS[order.status]}</span>
                    <span aria-hidden="true" className="font-display text-xl font-bold">Pedido {order.number} <span className="font-sans text-base font-normal text-muted">{order.time}</span></span>
                    <span aria-hidden="true"><Badge tone={STATUS_TONES[order.status]}>{STATUS_LABELS[order.status]}</Badge></span>
                  </p>
                  <OrderSteps status={order.status} />
                  <ul className="space-y-1 border-t border-line pt-3">
                    {order.items.map((item, i) => (
                      <li key={i} className="flex justify-between gap-3"><span className="min-w-0 break-words">{item.quantity}x {item.name}</span><span>{formatPrice(item.cents)}</span></li>
                    ))}
                  </ul>
                  <p className="flex justify-between border-t border-line pt-3 font-bold"><span>Total</span><span className="text-price">{formatPrice(order.totalCents)}</span></p>
                  <CancelOrder orderId={order.id} number={order.number} status={order.status} request={order.cancel} url="/mesa/cancelar" />
                </li>
              ))}
            </ul>
          </section>
        )}
        bill={tab && tab.total > 0
          ? <Bill tab={{ ...tab, pix: tab.pix && onlineEnabled() }} />
          : <Empty title="Nada na conta ainda"><p>O que a mesa pedir aparece aqui, e você paga por aqui também.</p></Empty>}
        foot={<Contact about={view.about} />}
      />
    </>
  )
}
