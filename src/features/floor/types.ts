import type { IconName } from '@/components/icons'

export type SpotStatus = 'free' | 'occupied' | 'reserved' | 'bill' | 'paid'
export type FloorSpot = {
  id: string; label: string; seats: number; status: SpotStatus
  /** O que está gravado na mesa, sem contar a comanda. Vai de volta em `seen` para um toque atrasado não valer. */
  hold: 'free' | 'occupied' | 'reserved' | 'paid'
  since: string | null; call: string | null
  tab: { due: number; items: { name: string; quantity: number; progress: string }[] } | null
  group: { id: string; name: string; party: number } | null
}
export type FloorSector = { id: string; name: string; spots: FloorSpot[] }

export type Entry = {
  id: string; name: string; whatsapp: string | null; party: number; status: 'waiting' | 'called' | 'seated' | 'cancelled'
  spot: string | null; time: string; minutes: number; self: boolean
}

/** Cada situação tem cor, ícone e nome: no sol forte a cor sozinha não basta. */
export const SPOT_STATUS: Record<SpotStatus, { label: string; plural: string; icon: IconName; look: string }> = {
  free: { label: 'Livre', plural: 'Livres', icon: 'check', look: 'border-good bg-good-soft text-good' },
  occupied: { label: 'Ocupada', plural: 'Ocupadas', icon: 'team', look: 'border-brand-deep bg-brand text-white' },
  bill: { label: 'Conta', plural: 'Conta', icon: 'tabs', look: 'border-price bg-price text-white' },
  paid: { label: 'Paga', plural: 'Pagas', icon: 'dollar', look: 'border-dashed border-field bg-white text-ink' },
  reserved: { label: 'Reservada', plural: 'Reservadas', icon: 'clock', look: 'border-warn bg-warn-soft text-warn' },
}

export const people = (n: number) => `${n} ${n === 1 ? 'pessoa' : 'pessoas'}`
