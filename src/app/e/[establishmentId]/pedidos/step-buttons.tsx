'use client'
import Link from 'next/link'
import { can, type MemberRole } from '@/auth/permissions'
import { Icon } from '@/components/icons'
import { ReasonButton } from '@/components/reason-button'
import { Button, buttonClass } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { cancelWarning, canStep, STATION_LABELS, type Step, type Ticket } from '@/features/orders/board'

const FORWARD: Partial<Record<Step, string>> = { pending: 'Preparar', preparing: 'Pronto', ready: 'Entregue' }
const BACK: Partial<Record<Step, string>> = { preparing: 'Aguardando confirmação', ready: 'Preparando', delivered: 'Pronto' }

/** Um toque anda uma etapa; a seta volta. Em Aguardando, no lugar da seta fica o recusar. */
export function StepButtons({ ticket, establishmentId, role, deliveries }: { ticket: Ticket; establishmentId: string; role: MemberRole | null; deliveries: boolean }) {
  const { send, sending, busy, error } = useAct(establishmentId)
  const { order, station, step } = ticket
  const forward = canStep(role, ticket, true)
  const back = canStep(role, ticket, false)
  // Recusar tira o pedido da conta: é de dono ou gerente. O salão é orientado a chamar.
  const reject = step === 'pending' && can(role, 'orders.cancel')
  const call = step === 'pending' && !reject && can(role, 'orders.decide')
  // Pronto, quem anda o pedido de delivery é a tela Entregas.
  const away = !!order.delivery && step === 'ready' && deliveries
  if (!forward && !back && !reject && !away && !call) return null
  const move = (ahead: boolean) => void send({ kind: 'step', id: order.id, station: station ?? order.items[0].station, from: step, forward: ahead })
  const name = `pedido ${order.number}${station ? `, ${STATION_LABELS[station]}` : ''}`
  return (
    <div className="space-y-1">
      <div className="flex gap-2">
        {away && <Link href={`/e/${establishmentId}/entregas`} className={buttonClass()} aria-label={`Entregar o pedido ${order.number}`}><Icon name="delivery" />Entregas</Link>}
        {back && (
          <Button type="button" variant="secondary" className={forward || away ? 'w-16! shrink-0' : ''} disabled={busy} aria-label={`Voltar o ${name} para ${BACK[step]}`} onClick={() => move(false)}>
            <Icon name="back" />{!forward && !away && `Voltar para ${BACK[step]}`}
          </Button>
        )}
        {reject && (
          <ReasonButton
            establishmentId={establishmentId} body={{ kind: 'reject', id: order.id }} question={`Recusar o pedido ${order.number}?`} warning={order.moneyAtRisk ? cancelWarning(order) : undefined}
            className="w-16! shrink-0" label={`Recusar o ${name}`}
          >
            <Icon name="close" />
          </ReasonButton>
        )}
        {forward && (
          <Button type="button" disabled={busy} aria-label={`${FORWARD[step]}: ${name}`} onClick={() => move(true)}>
            {sending ? 'Enviando…' : <>{FORWARD[step]}<Icon name="forward" /></>}
          </Button>
        )}
      </div>
      {call && <p className="text-base text-muted">Para recusar, chame o dono ou gerente.</p>}
      {error && <p role="alert" className="text-base font-semibold text-price">{error}</p>}
    </div>
  )
}
