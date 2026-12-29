import type { MemberRole } from '@/auth/permissions'
import type { DeliveryPay, DeliveryStatus } from '@/features/delivery/types'
import type { CancelReason } from './cancel'

export type Station = 'kitchen' | 'bar'
export type Step = 'pending' | 'preparing' | 'ready' | 'delivered'
export type BoardItem = {
  id: string; name: string; quantity: number; station: Station; progress: 'queued' | 'preparing' | 'ready' | 'delivered'
  options: string[]; doneness: string | null
  readyAt: string | null; readyBy: string | null; deliveredAt: string | null; deliveredBy: string | null
}
export type RequestState = 'available' | 'waiting' | 'keep' | 'review' | 'cancel'
export type BoardOrder = {
  requestState?: RequestState
  id: string; number: number; spot: string; status: string; note: string; totalCents: number; time: string
  /** O cliente pediu para cancelar, e a equipe ainda não respondeu. */ cancel: CancelReason | null
  /** Só para dono e gerente: a comanda já recebeu ou tem cobrança não resolvida. */ moneyAtRisk: boolean
  autoAt: string | null; customer: string | null; whatsapp: string | null; waiter: string | null; items: BoardItem[]
  /** Só nos pedidos de delivery. `address` vem para quem fala com o cliente. */
  delivery: { status: DeliveryStatus; pay: DeliveryPay; paid: boolean; feeCents: number; courier: string | null; address: string | null } | null
}
/** Um cartão do quadro. Aguardando é o pedido inteiro; depois, cozinha e bar andam separados. */
export type Ticket = { key: string; order: BoardOrder; station: Station | null; step: Step; items: BoardItem[] }

/** O que a pessoa lê antes de confirmar um cancelamento. */
export const cancelWarning = ({ moneyAtRisk }: BoardOrder) => moneyAtRisk
  ? 'Esta comanda já recebeu pagamento ou tem cobrança sem resultado. Cancelar não devolve dinheiro: pode haver valor a devolver.'
  : 'Cancelar não devolve dinheiro. Se já houve pagamento, pode sobrar valor a devolver.'

export const STATION_LABELS: Record<Station, string> = { kitchen: 'Cozinha', bar: 'Bar' }
export const stationsOf = (order: BoardOrder) =>
  (['kitchen', 'bar'] as const).filter((s) => order.items.some((i) => i.station === s))

export function ticketsOf(order: BoardOrder, area: Station | 'all' = 'all'): Ticket[] {
  if (order.status === 'cancelled') return []
  const stations = stationsOf(order).filter((s) => area === 'all' || s === area)
  if (order.status === 'pending') {
    const items = order.items.filter((i) => stations.includes(i.station))
    return items.length ? [{ key: order.id, order, station: null, step: 'pending', items }] : []
  }
  return stations.map((station) => {
    const items = order.items.filter((i) => i.station === station)
    // A estação anda junta: todos os itens dela estão na mesma etapa.
    return { key: `${order.id}:${station}`, order, station, step: items[0].progress as Step, items }
  })
}

/** O que o perfil pode fazer com o cartão. Espelha `public.step_order`, que confere de novo. */
export function canStep(role: MemberRole | null, { order, station, step }: Ticket, forward: boolean): boolean {
  const boss = role === 'owner' || role === 'manager'
  const floor = boss || role === 'waiter'
  const crew = boss || role === station
  // Pronto, o pedido de delivery segue na tela Entregas.
  if (order.delivery && (step === 'ready' || step === 'delivered') && (forward || order.delivery.status !== 'waiting')) return false
  switch (step) {
    case 'pending': return forward && (floor || stationsOf(order).some((s) => s === role))
    case 'preparing': return crew || (floor && !forward)
    case 'ready': return forward ? floor : crew
    case 'delivered': return floor && !forward
  }
}
