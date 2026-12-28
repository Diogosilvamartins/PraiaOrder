import type { CustomerTab, CustomerView, PaymentView } from '@/features/customer/session'
import type { ProtectionLevel } from '@/features/messages'
import type { CancelStatus } from '@/features/orders/cancel'
import type { OnlineNotice } from '@/features/service/staff'
import type { NextOpening } from '@/features/settings/hours'
import type { About } from '@/features/profile/about'
import type { Point, Position } from './geo'

export type DeliveryPay = 'online' | 'cash' | 'card'
export type DeliveryStatus = 'waiting' | 'out' | 'done' | 'cancelled'
type Item = { name: string; quantity: number; doneness: string | null; options: string[] }

export type DeliveryView = {
  about: About; enabled: boolean; open: boolean; opens: NextOpening | null
  feeCents: number; radius: number | null; point: Point | null; online: boolean
  menu: CustomerView['menu']
  orders: { id: string; number: number; status: string; delivery: DeliveryStatus }[]
}

export type PlaceDeliveryResult = { id: string; number: number }
  | { error: 'off' | 'closed' | 'far' | 'online_off' | 'change' | 'too_many' | 'busy' | 'invalid' | 'unavailable_item' | 'doneness' }

export type Track = PaymentView & {
  id: string; number: number; status: string; delivery: DeliveryStatus; cancel: CancelStatus | null; note: string; customer: string | null; time: string
  address: string; reference: string; to: Point | null; from: Point | null; courier: Position | null
  leftAt: string | null; doneAt: string | null
  items: (Item & { cents: number })[]
  feeCents: number; totalCents: number; pay: DeliveryPay; changeFor: number | null
  due: number; paid: number; online: boolean; publicKey: string | null; charge: CustomerTab['charge']; about: About
}
export type TrackFeed = { rev: string; courier: Position | null }

/** `customer` e `whatsapp` somem um dia depois; para o entregador, o número só vem com o pedido na mão. */
export type Delivery = OnlineNotice & {
  id: string; number: number; status: 'waiting' | 'out' | 'done'; note: string; time: string; leftAt: string | null; doneAt: string | null
  customer: string | null; whatsapp: string | null; address: string; reference: string; to: Point | null
  totalCents: number; due: number; pay: DeliveryPay; changeFor: number | null
  mine: boolean; courier: string | null; position: Position | null; items: Item[]
  /** Parte de `due` que voltou a ser devida por estorno. */
  refundDue: number
}
export type DeliveryBoard = { level: ProtectionLevel; point: Point | null; couriers: { id: string; name: string }[]; preparing: number; deliveries: Delivery[] }

/** As etapas que o cliente vê, na ordem. */
export const STAGES = [
  { label: 'Pedido recebido', hint: 'O estabelecimento já vai confirmar', icon: 'box' },
  { label: 'Preparando', hint: 'Estamos preparando seu pedido', icon: 'kitchen' },
  { label: 'Pronto', hint: 'Esperando o entregador', icon: 'check' },
  { label: 'Saiu para entrega', hint: 'Acompanhe no mapa', icon: 'delivery' },
  { label: 'Entregue', hint: 'Bom apetite!', icon: 'pin' },
] as const

export function stageOf({ status, delivery }: { status: string; delivery: DeliveryStatus }): number {
  if (delivery === 'done') return 4
  if (delivery === 'out') return 3
  if (status === 'ready') return 2
  return status === 'pending' ? 0 : 1
}
