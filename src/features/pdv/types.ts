import type { CustomerView } from '@/features/customer/session'
import type { ProtectionLevel } from '@/features/messages'
import type { OnlineNotice } from '@/features/service/staff'

export type PayMethod = 'cash' | 'pix' | 'credit' | 'debit' | 'online'
export type PdvSpot = OnlineNotice & { id: string; name: string; sector: string; status: 'open' | 'free' | 'occupied' | 'reserved' | 'paid'; waived: boolean
  /** Parte do que falta na comanda que voltou a ser devida por estorno. */
  refundDue: number }
export type PdvView = {
  online?: boolean
  checkouts?: SimilarCheckout[]
  servicePercent: number; level: ProtectionLevel; menu: CustomerView['menu']; spots: PdvSpot[] }

export type CashOpen = {
  id: string; opened: string; by: string | null; opening: number
  cash: number; pix: number; credit: number; debit: number; card: number
  deposits: number; withdrawals: number; expected: number
  movements: { id: string; kind: 'withdrawal' | 'deposit'; cents: number; note: string; time: string; by: string | null }[]
}
export type CashClosed = { id: string; opened: string; closed: string; by: string | null; expected: number; counted: number; note: string }
export type CashState = { open: CashOpen | null; closed: CashClosed[] }

export type SimilarCheckout = { key: string; number: number; cents: number; place: string }
export type SaleResult = { similar: SimilarCheckout }
  | { number: number; cents: number; closed: boolean }
  | { error: 'offline' | 'forbidden' | 'invalid' | 'cash_closed' | 'gone' | 'unavailable_item' | 'doneness' | 'price' | 'reserved' }
export type CashResult = { result: 'ok' | 'stale' | 'forbidden' | 'bad' }
