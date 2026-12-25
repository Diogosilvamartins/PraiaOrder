import Link from 'next/link'
import { PanelPage } from '@/components/panel'
import { RefreshButton } from '@/components/refresh-button'
import { Badge, Empty } from '@/components/ui'
import { formatPrice } from '@/features/money'
import { recentOrders, type StaffOrder } from '@/features/orders/list'
import { STATUS_LABELS, STATUS_TONES } from '@/features/orders/status'
import { pageContext } from '../page-context'

const line = (item: StaffOrder['items'][number]) =>
  `${item.quantity}x ${item.product_name}${item.options.length ? ` (${item.options.map((o) => o.name).join(', ')})` : ''}`

/** Lista e detalhe lado a lado; no celular, um de cada vez. O pedido aberto fica no endereço. */
export default async function Orders({ params, searchParams }: {
  params: Promise<{ establishmentId: string }>; searchParams: Promise<{ pedido?: string }>
}) {
  const { user, place } = await pageContext(params)
  const orders = await recentOrders(user.id, place.id)
  const { pedido } = await searchParams
  const selected = orders.find((o) => o.id === pedido)
  const base = `/e/${place.id}/pedidos`
  return (
    <PanelPage title="Pedidos" subtitle="Os 50 mais recentes" actions={<RefreshButton>Atualizar</RefreshButton>}>
      {orders.length === 0 ? (
        <Empty title="Nenhum pedido ainda"><p>Quando um cliente pedir pelo QR, o pedido aparece aqui.</p></Empty>
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
          <ul className={`space-y-4 ${selected ? 'max-lg:hidden' : ''}`}>
            {orders.map((order) => (
              <li key={order.id}>
                <Link
                  data-testid={`order-${order.number}`} href={`${base}?pedido=${order.id}`} scroll={false}
                  aria-current={order.id === selected?.id ? 'true' : undefined}
                  className={`card card-link block space-y-2 ${order.id === selected?.id ? 'border-brand! ring-2 ring-brand' : ''}`}
                >
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-display text-xl font-bold">Pedido {order.number}, {order.spot_name}</span>
                    <Badge tone={STATUS_TONES[order.status]}>{STATUS_LABELS[order.status]}</Badge>
                  </span>
                  <span className="block">{order.items.map(line).join(', ')}</span>
                  <span className="flex justify-between gap-3">
                    <span className="text-muted">{order.time}</span>
                    <strong className="text-price">{formatPrice(order.total_cents)}</strong>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {selected ? (
            <section aria-label="Detalhes do pedido" className="card space-y-4 lg:sticky lg:top-6">
              <Link href={base} scroll={false} className="inline-flex min-h-12 items-center font-bold text-brand underline lg:hidden">Voltar à lista</Link>
              <h2 className="text-2xl font-bold">Pedido {selected.number}</h2>
              <p className="flex flex-wrap items-center gap-3">
                <Badge tone={STATUS_TONES[selected.status]}>{STATUS_LABELS[selected.status]}</Badge>
                <span className="text-muted">{selected.spot_name}, {selected.time}</span>
              </p>
              <ul className="divide-y divide-line border-y border-line">
                {selected.items.map((item) => <li key={item.id} className="py-3 font-semibold">{line(item)}</li>)}
              </ul>
              {selected.note && <p className="rounded-control bg-warn-soft p-4 font-semibold text-warn">Observação: {selected.note}</p>}
              <p className="flex justify-between text-2xl font-bold"><span>Total</span><span>{formatPrice(selected.total_cents)}</span></p>
            </section>
          ) : (
            <p className="card hidden text-center text-muted lg:block">Toque em um pedido para ver os detalhes.</p>
          )}
        </div>
      )}
    </PanelPage>
  )
}
