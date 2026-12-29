'use client'
import { useEffect, useId, useRef } from 'react'
import { can, type MemberRole } from '@/auth/permissions'
import { Icon } from '@/components/icons'
import { ReasonButton } from '@/components/reason-button'
import { Badge, buttonClass } from '@/components/ui'
import { formatWhatsapp } from '@/features/customer/identity'
import { formatPrice } from '@/features/money'
import { cancelWarning, STATION_LABELS, ticketsOf, type BoardOrder, type Ticket } from '@/features/orders/board'
import { line } from '@/features/orders/line'
import { STATUS_LABELS, STATUS_TONES } from '@/features/orders/status'
import { DeliveryBadge } from './delivery-badge'
import { StepButtons } from './step-buttons'

/** Gaveta com tudo do pedido: itens, ponto da carne, quem preparou, quem entregou e os horários. */
export function OrderDetail({ order, role, deliveries, establishmentId, close }: {
  order: BoardOrder; role: MemberRole | null; deliveries: boolean; establishmentId: string; close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  useEffect(() => { dialog.current!.showModal() }, [])
  const tickets = ticketsOf(order)
  const open = !['pending', 'delivered', 'cancelled'].includes(order.status)
  const cancel = open && can(role, 'orders.cancel')
  const call = open && (role === 'waiter' || role === 'cashier')
  return (
    <dialog ref={dialog} className="sheet" aria-labelledby={heading} onClose={close} onClick={(event) => { if (event.target === dialog.current) dialog.current.close() }}>
      <div className="pb-safe">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-line bg-canvas px-5 py-3">
          <h2 id={heading} className="text-2xl font-bold">Pedido {order.number}</h2>
          <button type="button" aria-label="Fechar" className="rounded-control p-3 hover:bg-brand-soft" onClick={() => dialog.current!.close()}><Icon name="close" /></button>
        </div>
        <div className="space-y-5 p-5">
          <p className="flex flex-wrap items-center gap-3">
            <Badge tone={STATUS_TONES[order.status]}>{STATUS_LABELS[order.status]}</Badge>
            <span className="text-muted">{order.spot}, {order.time}</span>
          </p>
          {order.customer && (
            <p className="flex flex-wrap items-center justify-between gap-3">
              <span className="min-w-0"><span className="block text-base text-muted">Cliente</span><strong className="break-words">{order.customer}</strong></span>
              {order.whatsapp && (
                <a href={`https://wa.me/${order.whatsapp}`} target="_blank" rel="noopener noreferrer" aria-label={`Chamar ${order.customer} no WhatsApp`} className={`${buttonClass('secondary')} w-auto!`}>
                  WhatsApp {formatWhatsapp(order.whatsapp)}
                </a>
              )}
            </p>
          )}
          {order.delivery && (
            <section aria-label="Entrega" className="card space-y-2">
              <DeliveryBadge delivery={order.delivery} />
              {order.delivery.address && <p className="flex items-start gap-2"><Icon name="pin" className="mt-1 size-5" />{order.delivery.address}</p>}
              {order.delivery.courier && <p>Entregador: <strong>{order.delivery.courier}</strong></p>}
            </section>
          )}
          {order.note && <p className="rounded-control bg-warn-soft p-4 font-semibold text-warn">Observação: {order.note}</p>}
          {tickets.length === 0 && <Items items={order.items} />}
          {tickets.map((ticket) => (
            <section key={ticket.key} aria-label={ticket.station ? STATION_LABELS[ticket.station] : 'Itens'} className="card space-y-4">
              {ticket.station && tickets.length > 1 && <h3 className="text-xl font-bold">{STATION_LABELS[ticket.station]}</h3>}
              <Items items={ticket.items} />
              {ticket.station && <Facts ticket={ticket} />}
              <StepButtons ticket={ticket} establishmentId={establishmentId} role={role} deliveries={deliveries} />
            </section>
          ))}
          {!!order.delivery?.feeCents && <p className="flex justify-between text-muted"><span>Taxa de entrega</span><span>{formatPrice(order.delivery.feeCents)}</span></p>}
          <p className="flex justify-between text-2xl font-bold"><span>Total</span><span>{formatPrice(order.totalCents)}</span></p>
          {order.requestState === 'waiting' && <p role="status">Cancelamento solicitado à gestão.</p>}
          {order.requestState === 'keep' && <p>A gestão decidiu manter a venda.</p>}
          {order.requestState === 'review' && <p>Análise concluída pela gestão.</p>}
          {order.requestState === 'available' && !order.cancel && (
            <ReasonButton establishmentId={establishmentId} question={`Solicitar cancelamento da venda ${order.number}?`}
              warning="A gestão vai analisar. A solicitação não cancela a venda nem estorna o pagamento."
              body={{ kind: 'request-sale-cancel', est: establishmentId, id: order.id, byKey: false }}>
              Solicitar cancelamento
            </ReasonButton>
          )}
          {cancel && order.requestState !== 'waiting' && (
            <ReasonButton
              establishmentId={establishmentId} body={{ kind: 'cancel', id: order.id }} question={`Cancelar o pedido ${order.number}?`}
              warning={cancelWarning(order)}
            >
              Cancelar pedido
            </ReasonButton>
          )}
          {call && !order.requestState && <p className="text-muted">Para cancelar o pedido, chame o dono ou gerente.</p>}
        </div>
      </div>
    </dialog>
  )
}

function Items({ items }: { items: BoardOrder['items'] }) {
  return (
    <ul className="divide-y divide-line">
      {items.map((item) => (
        <li key={item.id} className="space-y-1 py-3 first:pt-0">
          <p className="text-xl font-bold">{line({ ...item, doneness: null })}</p>
          {item.doneness && <p className="font-semibold text-warn">Ponto da carne: {item.doneness}</p>}
        </li>
      ))}
    </ul>
  )
}

function Facts({ ticket: { order, station, step, items: [item] } }: { ticket: Ticket }) {
  const delivered = step === 'delivered'
  const facts = [
    [station === 'bar' ? 'Quem preparou' : 'Cozinheiro', item.readyBy ?? (step === 'preparing' ? 'Em preparo' : 'Sem registro')],
    ['Ficou pronto', item.readyAt ?? (step === 'preparing' ? 'Ainda não' : 'Sem registro')],
    [order.delivery ? 'Entregador' : 'Garçom', order.delivery ? order.delivery.courier ?? 'Ainda sem entregador' : item.deliveredBy ?? order.waiter ?? (delivered ? 'Sem registro' : 'Ainda sem garçom')],
    ['Foi entregue', item.deliveredAt ?? (delivered ? 'Sem registro' : 'Ainda não')],
  ]
  return (
    <dl className="grid grid-cols-2 gap-3">
      {facts.map(([label, value]) => (
        <div key={label}><dt className="text-base text-muted">{label}</dt><dd className="font-bold break-words">{value}</dd></div>
      ))}
    </dl>
  )
}
