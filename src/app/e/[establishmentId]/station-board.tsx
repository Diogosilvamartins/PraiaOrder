import { ActionButton } from '@/components/action-button'
import { PanelPage } from '@/components/panel'
import { Badge, Empty } from '@/components/ui'
import { line } from '@/features/orders/line'
import { stationQueue, type Station } from '@/features/orders/list'
import { staffFeed } from '@/features/service/staff'
import { pageContext } from './page-context'

const TITLES = { kitchen: 'Cozinha', bar: 'Bar' }

/** Fila de preparo. Compacta, para caber o máximo de pedidos na tela. */
export async function StationBoard({ params, station }: { params: Promise<{ establishmentId: string }>; station: Station }) {
  const { user, place } = await pageContext(params, `${station}.work`)
  await staffFeed(user.id, place.id)
  const orders = await stationQueue(user.id, place.id, station)
  return (
    <PanelPage title={TITLES[station]} subtitle="Do mais antigo para o mais novo">
      {orders.length === 0 ? (
        <Empty title="Nada para preparar"><p>Os pedidos aprovados aparecem aqui sozinhos.</p></Empty>
      ) : (
        <ul className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
          {orders.map((order) => {
            const mine = order.items.filter((i) => i.station === station && (i.progress === 'queued' || i.progress === 'preparing'))
            const started = mine.every((i) => i.progress === 'preparing')
            const act = { establishmentId: place.id }
            return (
              <li key={order.id} data-testid={`ticket-${order.number}`} className="card space-y-3 p-4!">
                <p className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-display text-xl font-bold">Pedido {order.number}</span>
                  <Badge tone={started ? 'neutral' : 'warn'}>{started ? 'Em preparo' : 'Na fila'}</Badge>
                </p>
                <p className="text-muted">{order.spot_name}, {order.time}</p>
                <ul className="divide-y divide-line border-y border-line">
                  {mine.map((item) => <li key={item.id} className="py-2 text-xl font-bold">{line(item)}</li>)}
                </ul>
                {order.note && <p className="rounded-control bg-warn-soft p-3 font-semibold text-warn">Observação: {order.note}</p>}
                <div className="grid grid-cols-2 gap-2">
                  {!started && <ActionButton {...act} variant="secondary" body={{ kind: 'start', id: order.id, station }} label={`Começar o pedido ${order.number}`}>Começar</ActionButton>}
                  <div className={started ? 'col-span-2' : ''}>
                    <ActionButton {...act} body={{ kind: 'ready', id: order.id, station }} label={`Pedido ${order.number} pronto`}>Pronto</ActionButton>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </PanelPage>
  )
}
