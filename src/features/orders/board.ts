import type { MemberRole } from '@/auth/permissions'

export type Station = 'kitchen' | 'bar'
export type Step = 'pending' | 'preparing' | 'ready' | 'delivered'
export type BoardItem = {
  id: string; name: string; quantity: number; station: Station; progress: 'queued' | 'preparing' | 'ready' | 'delivered'
  options: string[]; doneness: string | null
  readyAt: string | null; readyBy: string | null; deliveredAt: string | null; deliveredBy: string | null
}
export type BoardOrder = {
  id: string; number: number; spot: string; status: string; note: string; totalCents: number; time: string
  autoAt: string | null; customer: string | null; whatsapp: string | null; waiter: string | null; items: BoardItem[]
}
/** Um cartão do quadro. Aguardando é o pedido inteiro; depois, cozinha e bar andam separados. */
export type Ticket = { key: string; order: BoardOrder; station: Station | null; step: Step; items: BoardItem[] }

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
  switch (step) {
    case 'pending': return forward && (floor || stationsOf(order).some((s) => s === role))
    case 'preparing': return crew || (floor && !forward)
    case 'ready': return forward ? floor : crew
    case 'delivered': return floor && !forward
  }
}
