'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CancelOrder } from '@/app/mesa/cancel'
import { Pay } from '@/app/mesa/pay'
import { Contact } from '@/components/contact'
import { Icon, type IconName } from '@/components/icons'
import { PlaceMap, type Pin } from '@/components/map'
import { usePoll } from '@/components/poll'
import { Badge, Notice } from '@/components/ui'
import { useSound } from '@/components/use-sound'
import { agoLabel, distanceLabel, meters, STALE_SECONDS } from '@/features/delivery/geo'
import { STAGES, stageOf, type Track, type TrackFeed } from '@/features/delivery/types'
import { formatPrice } from '@/features/money'
import { line } from '@/features/orders/line'

const EVERY_MS = 5_000
/** A menos disso, o entregador está chegando. */
const NEAR_METERS = 300

export function Tracking({ code, order, feed, updated }: { code: string; order: Track; feed: TrackFeed; updated: string }) {
  const router = useRouter()
  const { play } = useSound()
  const rev = useRef(feed.rev)
  const [courier, setCourier] = useState(feed.courier)
  const stage = stageOf(order)
  const cancelled = order.delivery === 'cancelled'
  const over = cancelled || order.delivery === 'done'

  const offline = usePoll<TrackFeed>(`/delivery/${code}/${order.id}/estado`, (next) => {
    setCourier(next.courier)
    if (next.rev !== rev.current) router.refresh()
    rev.current = next.rev
  }, EVERY_MS)

  // Mudou de etapa: avisa com som e vibração, como um aplicativo.
  const shown = useRef(`${stage}${cancelled}`)
  useEffect(() => {
    const now = `${stage}${cancelled}`
    if (shown.current !== now) play()
    shown.current = now
  }, [stage, cancelled, play])

  const stale = !!courier && courier.seconds >= STALE_SECONDS
  const left = courier && order.to ? meters(courier, order.to) : null
  const near = left !== null && left < NEAR_METERS && !stale
  const pins: Pin[] = [
    ...(order.from ? [{ ...order.from, id: 'store', kind: 'store' as const, label: order.about.name }] : []),
    ...(order.to ? [{ ...order.to, id: 'home', kind: 'home' as const, label: 'Entregar aqui' }] : []),
    ...(courier ? [{ lat: courier.lat, lng: courier.lng, id: 'courier', kind: 'courier' as const, label: 'Seu entregador', stale }] : []),
  ]

  return (
    <>
      <header className="sticky top-0 z-30 bg-brand-deep text-white shadow-raised">
        <div className="mx-auto flex max-w-xl items-center justify-between gap-3 px-4 py-3">
          <Link href={`/delivery/${code}`} aria-label="Voltar ao cardápio" className="-ml-2 rounded-control p-3"><Icon name="back" /></Link>
          <div className="min-w-0 flex-1">
            <p className="truncate font-display text-xl font-bold">{order.about.name}</p>
            <h1 className="text-base text-brand-soft">Acompanhe seu pedido</h1>
          </div>
          <p className="flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5 text-base font-semibold">
            <span aria-hidden="true" className="relative flex size-2.5">
              {!offline && !over && <span className="absolute size-full animate-ping rounded-full bg-green-400 opacity-75" />}
              <span className={`relative size-2.5 rounded-full ${offline ? 'bg-amber-300' : 'bg-green-400'}`} />
            </span>
            {offline ? 'Sem sinal' : over ? 'Encerrado' : 'Ao vivo'}
          </p>
        </div>
      </header>
      <main className="mx-auto max-w-xl space-y-5 px-4 py-6">
        {offline && <Notice message="Sem conexão. Tentando de novo; o que está na tela pode estar desatualizado." />}
        <section aria-label="Pedido" className="card space-y-1">
          <p className="flex flex-wrap items-center justify-between gap-2">
            <strong className="font-display text-3xl">Pedido {order.number}</strong><Badge>Delivery</Badge>
          </p>
          {order.customer && <p className="font-semibold">{order.customer}</p>}
          <p className="text-muted">{order.time}</p>
        </section>

        {!cancelled && (order.due > 0 || order.attempt) && order.pay === 'online' && (
          <Card title={`Falta pagar ${formatPrice(order.due)}`} icon="money">
            {order.status === 'pending' && <p>O preparo começa quando o pagamento cair.</p>}
            {order.online
              ? <Pay
                  due={order.due} payment={order} charge={order.charge} pix publicKey={order.publicKey} url={`/delivery/${code}/${order.id}/pagar`} split={false}
                  help="fale com o estabelecimento" manager="fale com o dono ou gerente do estabelecimento"
                />
              : <Notice message="O pagamento pelo celular está desligado. Fale com o estabelecimento." />}
          </Card>
        )}

        {order.delivery === 'out' && (
          <section aria-label="Entregador" className="space-y-3">
            <p role="status" className={`flex items-center gap-3 rounded-card p-4 text-xl font-bold ${near ? 'bg-good text-white' : 'bg-good-soft text-good'}`}>
              <Icon name="delivery" className="size-8" />
              {near ? 'Seu pedido está chegando!' : left !== null ? `O entregador está a ${distanceLabel(left)}` : 'Seu pedido está a caminho'}
            </p>
            <PlaceMap label="Mapa da entrega" className="h-80" pins={pins} center={order.from ?? undefined} />
            <p className="text-base text-muted">
              {courier ? `Última posição do entregador: ${agoLabel(courier.seconds)}.` : 'Esperando a posição do entregador.'}
              {!order.to && ' Com o endereço digitado, o mapa mostra só o entregador.'}
            </p>
          </section>
        )}

        <Card title="Status do pedido">
          {cancelled ? (
            <div className="flex items-start gap-3 rounded-control border border-price p-4">
              <Icon name="close" className="size-7 text-price" />
              <div>
                <p className="font-bold text-price">Pedido cancelado</p>
                <p>{order.paid > 0 ? `Você pagou ${formatPrice(order.paid)}. Fale com o estabelecimento para receber de volta.` : 'Fale com o estabelecimento para saber mais.'}</p>
              </div>
            </div>
          ) : (
            <>
              <ol>
                {STAGES.map((step, i) => {
                  const done = i <= stage
                  return (
                    <li key={step.label} aria-current={i === stage ? 'step' : undefined} className="flex gap-4">
                      <div className="flex flex-col items-center">
                        <span className={`grid size-11 place-items-center rounded-full transition-colors duration-500 ${done ? 'bg-brand text-white shadow-card' : 'bg-line text-muted'} ${i === stage && !over ? 'animate-pulse' : ''}`}><Icon name={step.icon} className="size-5" /></span>
                        {i < STAGES.length - 1 && <span aria-hidden="true" className={`h-8 w-0.5 ${i < stage ? 'bg-brand' : 'bg-line'}`} />}
                      </div>
                      <div className="pt-2">
                        <p className={done ? 'font-bold' : 'text-muted'}>{step.label}{i === 3 && order.leftAt && `, ${order.leftAt}`}{i === 4 && order.doneAt && `, ${order.doneAt}`}</p>
                        {i === stage && <p className="text-base">{step.hint}</p>}
                      </div>
                    </li>
                  )
                })}
              </ol>
              <div role="presentation" className="mt-5 h-2 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full bg-brand transition-[width] duration-700" style={{ width: `${((stage + 1) / STAGES.length) * 100}%` }} /></div>
              <p className="mt-1 text-right text-base text-muted">{stage + 1} de {STAGES.length} etapas</p>
              {order.delivery === 'waiting' && <CancelOrder orderId={order.id} number={order.number} status={order.status} request={order.cancel} url={`/delivery/${code}/${order.id}/cancelar`} />}
            </>
          )}
        </Card>

        {(order.address || order.reference || order.to) && (
          <Card title="Onde entregar" icon="pin">
            <p>{order.address || 'No ponto marcado no mapa'}</p>
            {order.reference && <p className="text-muted">{order.reference}</p>}
          </Card>
        )}

        <Card title="Itens do pedido">
          <ul className="space-y-2">
            {order.items.map((item, i) => <li key={i} className="flex justify-between gap-3"><span>{line(item)}</span><span className="whitespace-nowrap">{formatPrice(item.cents)}</span></li>)}
          </ul>
          {order.note && <p className="text-muted">Observação: {order.note}</p>}
          <p className="flex justify-between border-t border-line pt-2 text-muted"><span>Taxa de entrega</span><span>{order.feeCents ? formatPrice(order.feeCents) : 'Grátis'}</span></p>
          <p className="flex justify-between border-t border-line pt-2 text-xl font-bold"><span>Total</span><span className="text-price">{formatPrice(order.totalCents)}</span></p>
          {!cancelled && (
            <p className="font-semibold">
              {order.due === 0 ? 'Pago' : order.pay === 'cash' ? `Pagar na entrega em dinheiro${order.changeFor ? `, com troco para ${formatPrice(order.changeFor)}` : ''}`
                : order.pay === 'card' ? 'Pagar na entrega com cartão' : 'Ainda não pago'}
            </p>
          )}
        </Card>
        <p className="text-center text-base text-muted">Última mudança vista às {updated}</p>
        <Contact about={order.about} />
      </main>
    </>
  )
}

function Card({ title, icon, children }: { title: string; icon?: IconName; children: ReactNode }) {
  return (
    <section aria-label={title} className="card relative space-y-3 has-[[data-back]]:pt-16">
      <h2 className="flex items-center gap-2 text-xl font-bold">{icon && <Icon name={icon} />}{title}</h2>
      {children}
    </section>
  )
}
