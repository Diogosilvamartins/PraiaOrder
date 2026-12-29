import { can, sees } from '@/auth/permissions'
import { ActionButton } from '@/components/action-button'
import { PanelPage } from '@/components/panel'
import { ReasonButton } from '@/components/reason-button'
import { formatPrice } from '@/features/money'
import { CANCEL_REASONS } from '@/features/orders/cancel'
import { cancelWarning } from '@/features/orders/board'
import { line } from '@/features/orders/line'
import { orderBoard, saleRequests } from '@/features/orders/list'
import { openCalls, staffFeed } from '@/features/service/staff'
import { pageContext } from '../page-context'
import { OrderBoard } from './board'

export default async function Orders({ params }: { params: Promise<{ establishmentId: string }> }) {
  const { user, place } = await pageContext(params, 'orders.view')
  // Primeiro o prazo de aprovação, depois a leitura.
  await staffFeed(user.id, place.id)
  const [orders, calls] = await Promise.all([orderBoard(user.id, place.id), openCalls(user.id, place.id)])
  const requests = await saleRequests(user.id, place.id, orders)
  const asked = orders.filter((o) => o.cancel)
  return (
    <PanelPage title="Pedidos" subtitle="Toque em um pedido para ver os detalhes">
      {calls.length > 0 && (
        <section aria-label="Chamadas do garçom">
          <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {calls.map((call) => (
              <li key={call.id} className="card space-y-3 border-2 border-warn!">
                <p className="font-display text-xl font-bold">{call.spot_name} está chamando</p>
                <p className="text-muted">Desde {call.time}{call.waiter && `. Garçom da mesa: ${call.waiter}`}</p>
                {can(place.role, 'orders.decide') && <ActionButton establishmentId={place.id} body={{ kind: 'resolve', id: call.id }}>Atendido</ActionButton>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {can(place.role, 'orders.cancel') && !!requests?.queue.length && (
        <section aria-label="Cancelamentos solicitados pela equipe" className="space-y-3">
          <h2 className="text-xl font-bold">Solicitações da equipe</h2>
          {requests.queue.map((sale) => (
            <article key={sale.id} className="card space-y-3 border-warn!">
              <h3 className="font-bold">Venda {sale.number} · {sale.spot} · {formatPrice(sale.cents)}</h3>
              <p className="break-words"><strong>{sale.name ?? 'Funcionário'}</strong> — {sale.reason}</p>
              <p>{sale.delivered ? 'Venda entregue. Registre a análise sem cancelar a venda ou movimentar o caixa.' : 'Cancelar o pedido não estorna o pagamento.'}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <ReasonButton establishmentId={place.id} variant="secondary" question={`Manter a venda ${sale.number}?`}
                  body={{ kind: 'resolve-sale-cancel', id: sale.id, choice: 'keep' }}>Manter venda</ReasonButton>
                <ReasonButton establishmentId={place.id} question={sale.delivered ? 'Concluir a análise sem alterar o caixa?' : `Cancelar a venda ${sale.number}?`}
                  warning={sale.delivered ? 'O resultado fica no histórico. Nenhum valor será devolvido.' : 'Confira os pagamentos. Cancelar não devolve dinheiro.'}
                  body={{ kind: 'resolve-sale-cancel', id: sale.id, choice: sale.delivered ? 'review' : 'cancel' }}>
                  {sale.delivered ? 'Registrar análise' : 'Autorizar cancelamento'}
                </ReasonButton>
              </div>
            </article>
          ))}
        </section>
      )}
      {asked.length > 0 && can(place.role, 'orders.decide') && (
        <section aria-label="Cancelamentos pedidos">
          <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {asked.map((order) => (
              <li key={order.id} className="card space-y-3 border-2 border-price!">
                <p className="font-display text-xl font-bold">Cancelar o pedido {order.number}?</p>
                <p>{order.spot}{order.customer && `, ${order.customer}`}: <strong>{CANCEL_REASONS[order.cancel!].toLowerCase()}</strong></p>
                <p className="text-muted">{order.items.map(line).join(', ')}. {formatPrice(order.totalCents)}</p>
                <div className="grid grid-cols-2 gap-2">
                  <ActionButton establishmentId={place.id} variant="secondary" label={`Manter o pedido ${order.number}`} body={{ kind: 'decide-cancel', id: order.id, approve: false }}>Manter</ActionButton>
                  {can(place.role, 'orders.cancel') && (
                    <ReasonButton establishmentId={place.id} label={`Autorizar o cancelamento do pedido ${order.number}`} question={`Autorizar o cancelamento do pedido ${order.number}?`}
                      warning={cancelWarning(order)} body={{ kind: 'decide-cancel', id: order.id, approve: true }}>Autorizar</ReasonButton>
                  )}
                </div>
                {!can(place.role, 'orders.cancel') && <p className="text-base text-muted">Para autorizar, chame o dono ou gerente.</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <OrderBoard establishmentId={place.id} role={place.role} orders={orders.map((o) => ({ ...o, requestState: requests?.states[o.id] }))} deliveries={sees(place, 'delivery.work')} />
    </PanelPage>
  )
}
