'use client'
import { useState } from 'react'
import type { MemberRole } from '@/auth/permissions'
import { useRemembered } from '@/components/remembered'
import { Badge } from '@/components/ui'
import { STATION_LABELS, ticketsOf, type BoardOrder, type Station, type Step, type Ticket } from '@/features/orders/board'
import { CANCEL_REASONS } from '@/features/orders/cancel'
import { line } from '@/features/orders/line'
import { STATUS_LABELS, STATUS_TONES } from '@/features/orders/status'
import { OrderDetail } from './detail'
import { DeliveryBadge } from './delivery-badge'
import { StepButtons } from './step-buttons'

const COLUMNS: { step: Step; title: string; empty: string }[] = [
  { step: 'pending', title: 'Aguardando confirmação', empty: 'Nenhum pedido esperando.' },
  { step: 'preparing', title: 'Preparando', empty: 'Nada em preparo.' },
  { step: 'ready', title: 'Pronto', empty: 'Nada para entregar.' },
]
const AREAS = [['all', 'Todos'], ['kitchen', 'Cozinha'], ['bar', 'Bar']] as const

export function OrderBoard({ establishmentId, role, orders, deliveries }: { establishmentId: string; role: MemberRole | null; orders: BoardOrder[]; /** Se a pessoa vê a tela Entregas. */ deliveries: boolean }) {
  // Cozinha e bar veem só o que é deles; os outros escolhem.
  const own = role === 'kitchen' || role === 'bar' ? role : null
  const [picked, setPicked] = useRemembered<Station | 'all'>(`area:${establishmentId}`, 'all')
  const [openId, setOpenId] = useState<string | null>(null)
  const area = own ?? picked
  const tickets = orders.flatMap((order) => ticketsOf(order, area))
  const done = orders.filter((o) => ['delivered', 'cancelled'].includes(o.status) && (area === 'all' || o.items.some((i) => i.station === area))).reverse()
  const opened = orders.find((o) => o.id === openId)

  return (
    <>
      {!own && (
        <div role="group" aria-label="Quem prepara" className="grid grid-cols-3 gap-2 md:max-w-md">
          {AREAS.map(([value, label]) => (
            <button
              key={value} type="button" aria-pressed={area === value} onClick={() => setPicked(value)}
              className={`min-h-12 rounded-full border px-4 font-semibold ${area === value ? 'border-brand bg-brand text-white' : 'border-field bg-white'}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {/* No celular as colunas ficam lado a lado e deslizam; os atalhos levam direto a cada uma. */}
      <nav aria-label="Etapas" className="grid grid-cols-3 gap-2 md:hidden">
        {COLUMNS.map(({ step, title }) => (
          <a key={step} href={`#etapa-${step}`} className="flex min-h-12 flex-col items-center justify-center rounded-control border border-line bg-white px-1 text-center text-sm leading-tight font-semibold">
            {title.split(' ')[0]}<strong className="text-lg">{tickets.filter((t) => t.step === step).length}</strong>
          </a>
        ))}
      </nav>
      <div className="-mx-4 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-2 md:mx-0 md:grid md:grid-cols-3 md:overflow-visible md:px-0">
        {COLUMNS.map(({ step, title, empty }) => {
          const list = tickets.filter((t) => t.step === step)
          return (
            <section key={step} id={`etapa-${step}`} aria-label={title} className="w-[86%] shrink-0 scroll-mt-28 snap-center space-y-3 rounded-card bg-brand-soft p-3 md:w-auto md:min-w-0">
              <h2 className="flex items-center justify-between gap-2 px-1 text-xl font-bold">{title}<span className="rounded-full bg-white px-3 text-lg">{list.length}</span></h2>
              {list.length === 0 && <p className="px-1 pb-2 text-muted">{empty}</p>}
              <ul className="space-y-3">
                {list.map((ticket) => (
                  <Card key={ticket.key} ticket={ticket} establishmentId={establishmentId} role={role} deliveries={deliveries} showStation={!own && area === 'all'} open={() => setOpenId(ticket.order.id)} />
                ))}
              </ul>
            </section>
          )
        })}
      </div>

      {done.length > 0 && (
        <section aria-labelledby="encerrados" className="space-y-3">
          <h2 id="encerrados" className="text-2xl font-bold">Entregues e cancelados</h2>
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {done.map((order) => (
              <li key={order.id} data-testid={`done-${order.number}`}>
                <button type="button" aria-haspopup="dialog" onClick={() => setOpenId(order.id)} className="card card-link flex w-full items-center justify-between gap-3 p-4! text-left">
                  <span><strong>Pedido {order.number}</strong><span className="block text-muted">{order.spot}, {order.time}</span></span>
                  <Badge tone={STATUS_TONES[order.status]}>{STATUS_LABELS[order.status]}</Badge>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {opened && <OrderDetail key={opened.id} order={opened} role={role} deliveries={deliveries} establishmentId={establishmentId} close={() => setOpenId(null)} />}
    </>
  )
}

function Card({ ticket, establishmentId, role, deliveries, showStation, open }: {
  ticket: Ticket; establishmentId: string; role: MemberRole | null; deliveries: boolean; showStation: boolean; open: () => void
}) {
  const { order, station, items } = ticket
  return (
    <li data-testid={`ticket-${order.number}${station ? `-${station}` : ''}`} className="card space-y-3 p-4!">
      <button type="button" aria-haspopup="dialog" aria-label={`Ver o pedido ${order.number}`} onClick={open} className="block w-full space-y-2 rounded-control text-left">
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-display text-xl font-bold">Pedido {order.number}</span>
          {showStation && station && <Badge>{STATION_LABELS[station]}</Badge>}
        </span>
        <span className="block text-muted">{order.spot}, {order.time}</span>
        {order.delivery && <DeliveryBadge delivery={order.delivery} />}
        {order.customer && <span className="block font-semibold break-words">{order.customer}</span>}
        {items.map((item) => <span key={item.id} className="block text-xl font-bold">{line(item)}</span>)}
        {order.cancel && <span className="block rounded-control border border-price p-3 font-bold text-price">O cliente quer cancelar: {CANCEL_REASONS[order.cancel].toLowerCase()}</span>}
        {order.note && <span className="block rounded-control bg-warn-soft p-3 font-semibold text-warn">Observação: {order.note}</span>}
        {order.autoAt && <span className="block text-base text-muted">Aprova sozinho às {order.autoAt}.</span>}
      </button>
      <StepButtons ticket={ticket} establishmentId={establishmentId} role={role} deliveries={deliveries} />
    </li>
  )
}
