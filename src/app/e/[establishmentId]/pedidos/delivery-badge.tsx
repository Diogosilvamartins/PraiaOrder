import { Badge } from '@/components/ui'
import type { BoardOrder } from '@/features/orders/board'

const PLACES = { waiting: 'Delivery', out: 'Saiu para entrega', done: 'Delivery entregue', cancelled: 'Delivery' }

/** Avisa a equipe antes de preparar: pago pelo celular, ou o que falta. */
export function DeliveryBadge({ delivery: { status, pay, paid } }: { delivery: NonNullable<BoardOrder['delivery']> }) {
  return (
    <span className="flex flex-wrap gap-2">
      <Badge>{PLACES[status]}</Badge>
      {status !== 'cancelled' && <Badge tone={paid ? 'good' : 'warn'}>{paid ? 'Pago' : pay === 'online' ? 'Ainda não pago' : 'Paga na entrega'}</Badge>}
    </span>
  )
}
