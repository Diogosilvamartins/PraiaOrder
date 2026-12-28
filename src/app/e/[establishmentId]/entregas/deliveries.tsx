'use client'
import Link from 'next/link'
import { useState, type ReactNode } from 'react'
import { can, type MemberRole } from '@/auth/permissions'
import { Icon } from '@/components/icons'
import { PlaceMap, type Pin } from '@/components/map'
import { usePoll } from '@/components/poll'
import { Badge, Button, LinkButton, Notice } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { useCourier, type CourierState } from '@/components/use-courier'
import { formatWhatsapp } from '@/features/customer/identity'
import { agoLabel, distanceLabel, meters, routeUrl, STALE_SECONDS, type Position } from '@/features/delivery/geo'
import type { Delivery, DeliveryBoard } from '@/features/delivery/types'
import { formatPrice } from '@/features/money'
import { line } from '@/features/orders/line'
import { RefundBalance, Verifying } from '../comandas/pay'
import { DebtDialog } from '../comandas/release'

const EVERY_MS = 5_000
const PAID_WITH = [['cash', 'Dinheiro'], ['card', 'Cartão'], ['pix', 'Pix']] as const
const GPS: Record<CourierState, { text: string; good?: boolean }> = {
  asking: { text: 'Procurando a sua localização. Se o celular perguntar, toque em Permitir.' },
  on: { text: 'Localização ligada. Deixe esta tela aberta e o celular desbloqueado: assim o cliente acompanha você no mapa.', good: true },
  denied: { text: 'A localização está bloqueada, e o cliente não vê você no mapa. Libere nas configurações do site e recarregue.' },
  unavailable: { text: 'Sem sinal de GPS agora. Tentando de novo.' },
  offline: { text: 'Sem internet agora. A localização volta a ser enviada sozinha.' },
}

export function Deliveries({ establishmentId, name, role, enabled, orders, board }: {
  establishmentId: string; name: string; role: MemberRole | null; enabled: boolean; /** Se a pessoa vê a tela Pedidos. */ orders: boolean; board: DeliveryBoard
}) {
  const [positions, setPositions] = useState<Record<string, Position>>(
    () => Object.fromEntries(board.deliveries.flatMap((d) => (d.position ? [[d.id, d.position]] : []))))
  usePoll<{ positions: Record<string, Position> }>(`/e/${establishmentId}/entregas/posicoes`, (data) => setPositions(data.positions), EVERY_MS)

  const ready = board.deliveries.filter((d) => d.status === 'waiting')
  const out = board.deliveries.filter((d) => d.status === 'out')
  const done = board.deliveries.filter((d) => d.status === 'done').reverse()
  const carrying = out.some((d) => d.mine)
  const till = { establishmentId, courier: role === 'courier', manager: can(role, 'payments.resolve'), level: board.level }
  const gps = useCourier(establishmentId, carrying)

  // Quem leva vários pedidos aparece uma vez só no mapa.
  const couriers = new Map(out.flatMap((d) => (positions[d.id] ? [[d.mine ? 'eu' : d.courier ?? d.id, { ...positions[d.id], label: d.mine ? 'Você' : d.courier ?? 'Entregador' }]] : [])))
  const pins: Pin[] = [
    ...(board.point ? [{ ...board.point, id: 'store', kind: 'store' as const, label: name }] : []),
    ...out.flatMap((d) => (d.to ? [{ ...d.to, id: d.id, kind: 'home' as const, label: `Pedido ${d.number}` }] : [])),
    ...[...couriers].map(([key, { lat, lng, seconds, label }]) => ({ lat, lng, id: `courier:${key}`, kind: 'courier' as const, label, stale: seconds >= STALE_SECONDS })),
  ]

  return (
    <>
      {!enabled && role !== 'courier' && (
        <Notice message={`O delivery está desligado.${can(role, 'operation.update') ? ' Ligue em Configurações, na aba Delivery.' : ' O dono ou o gerente liga em Configurações.'}`} />
      )}
      {carrying && <Notice message={GPS[gps].text} good={GPS[gps].good} />}
      {out.length > 0 && pins.length > 0 && <PlaceMap label="Mapa das entregas" className="h-80 lg:h-96" pins={pins} />}

      {out.length > 0 && (
        <Section title="A caminho" icon="delivery" count={out.length}>
          {out.map((d) => <Card key={d.id} delivery={d} {...till}><OnTheWay {...till} delivery={d} position={positions[d.id]} /></Card>)}
        </Section>
      )}
      <Section title="Prontos para entrega" icon="check" count={ready.length} empty={board.preparing > 0 ? 'Nada pronto ainda.' : 'Nenhum pedido esperando entrega.'}>
        {ready.map((d) => <Card key={d.id} delivery={d} {...till}><Leave establishmentId={establishmentId} delivery={d} couriers={role === 'courier' ? [] : board.couriers} /></Card>)}
      </Section>
      {orders && board.preparing > 0 && (
        <p><Link href={`/e/${establishmentId}/pedidos`} className="inline-flex min-h-12 items-center gap-2 font-bold text-brand underline">
          {board.preparing} {board.preparing === 1 ? 'pedido de delivery ainda está em Pedidos' : 'pedidos de delivery ainda estão em Pedidos'}
        </Link></p>
      )}
      {done.length > 0 && (
        <section aria-labelledby="entregues" className="space-y-3">
          <h2 id="entregues" className="text-2xl font-bold">Entregues recentemente</h2>
          <ul className="space-y-2">
            {done.map((d) => (
              <li key={d.id} data-testid={`done-${d.number}`} className="flex flex-wrap items-center justify-between gap-x-4 rounded-control border border-line bg-card px-4 py-3">
                <span><strong>Pedido {d.number}</strong><span className="block text-muted">{[d.doneAt, d.courier].filter(Boolean).join(', ')}</span></span>
                <span className="font-semibold">{formatPrice(d.totalCents)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

function Section({ title, icon, count, empty, children }: { title: string; icon: 'check' | 'delivery'; count: number; empty?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-3">
      <h2 className="flex items-center gap-2 text-2xl font-bold"><Icon name={icon} className="size-6 text-good" />{title} ({count})</h2>
      {count === 0 ? <p className="card py-8 text-center text-muted">{empty}</p> : <ul className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">{children}</ul>}
    </section>
  )
}

/**
 * Em `completa`, o banco não conclui a entrega com cobrança online sem resultado, e a tela não oferece receber
 * (RF-29 e UI-08).
 */
const awaiting = (level: DeliveryBoard['level'], d: Delivery) => level === 'completa' && d.reserved > 0

function Card({ delivery: d, establishmentId, courier, manager, level, children }: {
  delivery: Delivery; establishmentId: string; courier: boolean; manager: boolean; level: DeliveryBoard['level']; children: ReactNode
}) {
  const blocked = awaiting(level, d)
  return (
    <li data-testid={`delivery-${d.number}`} className="card space-y-3 border-2 border-good! bg-good-soft!">
      <div className="flex items-start justify-between gap-3">
        <strong className="font-display text-2xl">Pedido {d.number}</strong>
        <span className="text-right text-muted">{d.leftAt ? `Saiu às ${d.leftAt}` : `Pedido às ${d.time}`}</span>
      </div>
      {d.customer && <p className="font-semibold break-words">{d.customer}</p>}
      <p className="flex items-start gap-2"><Icon name="pin" className="mt-1 size-5" /><span className="min-w-0 break-words">{d.address || 'Ponto marcado no mapa'}{d.reference && <span className="block text-muted">{d.reference}</span>}</span></p>
      <ul>{d.items.map((item, i) => <li key={i} className="font-semibold">{line(item)}</li>)}</ul>
      {d.note && <p className="rounded-control bg-warn-soft p-3 font-semibold text-warn">Observação: {d.note}</p>}
      <p className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-xl">{formatPrice(d.totalCents)}</strong>
        <Badge tone={d.due === 0 && !blocked ? 'good' : 'warn'}>{blocked ? 'Em confirmação' : d.due === 0 ? 'Pago' : d.pay === 'cash' ? 'Receber em dinheiro' : d.pay === 'card' ? 'Receber no cartão' : 'Ainda não pago'}</Badge>
      </p>
      {!blocked && d.due > 0 && d.pay === 'cash' && d.changeFor && <p className="font-semibold">Troco para {formatPrice(d.changeFor)}: leve {formatPrice(d.changeFor - d.due)}</p>}
      <Verifying establishmentId={establishmentId} spot={`Pedido ${d.number}`} online={d} level={level} courier={courier} />
      {d.refundDue > 0 && (
        <RefundBalance cents={d.refundDue}>
          <p>{manager ? 'Voltou a ser devido por devolução. Confira antes de cobrar, ou entregue com pendência.' : 'Voltou a ser devido por devolução. Fale com o dono ou gerente antes de cobrar.'}</p>
        </RefundBalance>
      )}
      {children}
    </li>
  )
}

/** Um toque: quem toca leva, ou o pedido vai com o entregador escolhido. */
function Leave({ establishmentId, delivery: d, couriers }: { establishmentId: string; delivery: Delivery; couriers: DeliveryBoard['couriers'] }) {
  const { send, busy, error } = useAct(establishmentId)
  const take = (courier?: string) => void send({ kind: 'deliver', id: d.id, step: 'take', ...(courier && { courier }) })
  return (
    <div className="space-y-2">
      {couriers.length > 0 && <p className="font-semibold">Quem leva?</p>}
      {couriers.map((c) => <Button key={c.id} type="button" disabled={busy} aria-label={`${c.name} leva o pedido ${d.number}`} onClick={() => take(c.id)}><Icon name="delivery" className="size-5" />{c.name}</Button>)}
      <Button type="button" variant={couriers.length ? 'secondary' : 'primary'} disabled={busy} aria-label={`Eu levo o pedido ${d.number}`} onClick={() => take()}><Icon name="delivery" className="size-5" />Eu levo</Button>
      {error && <p role="alert" className="text-base font-semibold text-price">{error}</p>}
    </div>
  )
}

function OnTheWay({ establishmentId, manager, level, delivery: d, position }: {
  establishmentId: string; manager: boolean; level: DeliveryBoard['level']; delivery: Delivery; position?: Position
}) {
  const blocked = awaiting(level, d)
  const { send, busy, error } = useAct(establishmentId)
  const finish = (method?: string) => void send({ kind: 'deliver', id: d.id, step: 'done', ...(method && { method }) })
  return (
    <div className="space-y-2">
      <p className="text-base">
        {d.mine ? 'Com você' : `Com ${d.courier ?? 'alguém que saiu da equipe'}`}
        {position ? `, posição de ${agoLabel(position.seconds)}${d.to ? `, a ${distanceLabel(meters(position, d.to))}` : ''}.` : ', ainda sem posição no mapa.'}
      </p>
      <div className="grid grid-cols-2 gap-2">
        {d.mine && <LinkButton variant="secondary" href={routeUrl(d.to, d.address)} target="_blank" rel="noopener noreferrer"><Icon name="pin" className="size-5" />Rota</LinkButton>}
        {d.whatsapp && <LinkButton variant="secondary" href={`https://wa.me/${d.whatsapp}`} target="_blank" rel="noopener noreferrer" aria-label={`Chamar ${d.customer} no WhatsApp ${formatWhatsapp(d.whatsapp)}`}>WhatsApp</LinkButton>}
      </div>
      {blocked ? (
        <p className="font-semibold">{manager ? 'Para receber, o pagamento online precisa ter resultado.' : 'Peça ajuda ao dono ou gerente para concluir esta entrega.'}</p>
      ) : d.due > 0 ? (
        <>
          <p className="font-semibold">Entregue. Recebi {formatPrice(d.due)} em:</p>
          <div className="grid grid-cols-3 gap-2">
            {PAID_WITH.map(([method, label]) => (
              <Button key={method} type="button" className="px-1!" variant={d.pay === method ? 'good' : 'secondary'} disabled={busy} aria-label={`Pedido ${d.number} entregue, ${label}`} onClick={() => finish(method)}>{label}</Button>
            ))}
          </div>
        </>
      ) : <Button type="button" variant="good" disabled={busy} aria-label={`Pedido ${d.number} entregue`} onClick={() => finish()}><Icon name="check" className="size-5" />Entregue</Button>}
      {manager && (blocked || d.refundDue > 0) && (
        <DebtDialog establishmentId={establishmentId} body={{ kind: 'deliver-with-debt', id: d.id }} trigger="Entregar com pendência"
          title={`Entregar o pedido ${d.number} com pendência?`} confirm="Confirmar entrega" failure="Não deu para concluir a entrega.">
          A entrega é concluída sem receber na porta. {formatPrice(d.due)} ficam como pendência na comanda deste pedido.
        </DebtDialog>
      )}
      <Button type="button" variant="danger" disabled={busy} aria-label={`Não consegui entregar o pedido ${d.number}`} onClick={() => void send({ kind: 'deliver', id: d.id, step: 'back' }, `Voltar o pedido ${d.number} para Prontos?`)}>Não consegui entregar</Button>
      {error && <p role="alert" className="text-base font-semibold text-price">{error}</p>}
    </div>
  )
}
