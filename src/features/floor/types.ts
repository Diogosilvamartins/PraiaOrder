import type { IconName } from '@/components/icons'

export type SpotStatus = 'free' | 'occupied' | 'reserved' | 'bill' | 'paid'
export type FloorSpot = {
  id: string; label: string; seats: number; status: SpotStatus
  /** O que está gravado na mesa, sem contar a comanda. Vai de volta em `seen` para um toque atrasado não valer. */
  hold: 'free' | 'occupied' | 'reserved' | 'paid'
  since: string | null; call: string | null
  /** Quem cuida da mesa: o primeiro que atendeu, ou quem o gerente escolheu. */
  waiter: { id: string; name: string } | null
  tab: { due: number; items: { name: string; quantity: number; progress: string }[] } | null
  group: { id: string; name: string; party: number } | null
}
export type FloorSector = { id: string; name: string; spots: FloorSpot[] }

export type Entry = {
  id: string; name: string; whatsapp: string | null; party: number; status: 'waiting' | 'called' | 'seated' | 'cancelled'
  spot: string | null; time: string; minutes: number; self: boolean
}

/** Cada situação tem cor, ícone e nome: no sol forte a cor sozinha não basta. `solid` é a mesma cor, cheia, para o filtro escolhido. */
export const SPOT_STATUS: Record<SpotStatus, { label: string; plural: string; icon: IconName; look: string; soft: string; solid: string }> = {
  free: { label: 'Livre', plural: 'Livres', icon: 'check', look: 'border-good bg-good-soft text-good', soft: 'border-good bg-good-soft text-good', solid: 'border-good bg-good text-white' },
  occupied: { label: 'Ocupada', plural: 'Ocupadas', icon: 'team', look: 'border-brand-deep bg-brand text-white', soft: 'border-brand bg-brand-soft text-brand-deep', solid: 'border-brand-deep bg-brand text-white' },
  bill: { label: 'Conta', plural: 'Conta', icon: 'tabs', look: 'border-price bg-price text-white', soft: 'border-price bg-white text-price', solid: 'border-price bg-price text-white' },
  paid: { label: 'Paga', plural: 'Pagas', icon: 'dollar', look: 'border-paid bg-paid-soft text-paid', soft: 'border-paid bg-paid-soft text-paid', solid: 'border-paid bg-paid text-white' },
  reserved: { label: 'Reservada', plural: 'Reservadas', icon: 'clock', look: 'border-warn bg-warn-soft text-warn', soft: 'border-warn bg-warn-soft text-warn', solid: 'border-warn bg-warn text-white' },
}

export const people = (n: number) => `${n} ${n === 1 ? 'pessoa' : 'pessoas'}`
