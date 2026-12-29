import 'server-only'
import { createHash, randomBytes } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { cookies } from 'next/headers'
import { z } from 'zod'
import { getDb } from '@/db/client'
import type { CancelStatus } from '@/features/orders/cancel'
import type { Station } from '@/features/orders/board'
import { DONENESS } from '@/features/orders/doneness'
import { qrImage } from '@/features/qr-image'
import type { ChargeKind } from '@/features/online-payment/order-state'
import type { NextOpening } from '@/features/settings/hours'
import type { About } from '@/features/profile/about'
import { identityInput } from './identity-input'

export const COOKIE = 'praia_mesa'
export const newToken = () => randomBytes(32).toString('base64url')
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

export type CustomerView = {
  sessionId: string; spotId: string; establishment: string; spot: string; identified: boolean
  open: boolean; opens: NextOpening | null; about: About
  menu: { id: string; name: string; emoji: string; products: {
    id: string; name: string; description: string; priceCents: number; asksDoneness: boolean; station: Station; image: string | null
    options: { id: string; name: string; priceCents: number }[]
  }[] }[]
  orders: { id: string; number: number; status: string; totalCents: number; time: string; cancel: CancelStatus | null; items: { name: string; quantity: number; cents: number }[] }[]
}

export const currentHash = async () => {
  const token = (await cookies()).get(COOKIE)?.value
  return token ? hashToken(token) : null
}

/** 'new' pede um cookie novo, 'kept' mantém o atual, 'busy' é o freio de sessões, null é QR que não vale. */
export async function openSession(qr: string, token: string): Promise<'new' | 'kept' | 'busy' | null> {
  if (!/^[0-9a-f]{64}$/.test(qr)) return null
  const [row] = await getDb().execute(sql`
    select private.open_customer_session(${qr}, ${hashToken(token)}, ${await currentHash()}) as result`)
  return row.result as 'new' | 'kept' | 'busy' | null
}

/**
 * A tentativa da própria sessão ainda sem resultado, o que ainda se pode pagar e se há outro pagamento em
 * confirmação, sem dizer de quem. Com a proteção desligada, `attempt` é nulo e `otherPayment`, falso.
 * `ended`: como terminou a última tentativa, enquanto não houver outra depois dela.
 */
export type PaymentView = {
  pixExpiresAt?: number | null
  attempt: { kind: ChargeKind; cents: number; state: 'creating' | 'waiting_pix' | 'in_review' | 'uncertain'; manual: boolean } | null
  available: number; otherPayment: boolean
  ended: { id: string; kind: ChargeKind; cents: number; state: 'refused' | 'cancelled' | 'expired' } | null
}

/** Sem sessão válida, a rota responde sem os campos de pagamento. */
export type CustomerFeed = { calling: boolean; rev: string } & Partial<PaymentView>

/** Também aplica a aprovação por prazo. */
export async function customerFeed(): Promise<CustomerFeed | null> {
  const hash = await currentHash()
  if (!hash) return null
  const [row] = await getDb().execute(sql`select private.customer_feed(${hash}) as feed`)
  return row.feed as CustomerFeed | null
}

/** Com `on` falso, desfaz o chamado da mesa. */
export async function callWaiter(on: boolean): Promise<'ok' | 'session'> {
  const hash = await currentHash()
  if (!hash) return 'session'
  const [row] = await getDb().execute(on ? sql`select private.call_waiter(${hash}) as result` : sql`select private.cancel_call(${hash}) as result`)
  return row.result as 'ok' | 'session'
}

/** Encerra só a sessão deste aparelho. A conta e os pedidos continuam na mesa. */
export async function leaveTable(): Promise<void> {
  const hash = await currentHash()
  if (hash) await getDb().execute(sql`select private.leave_table(${hash})`)
}

export async function customerView(): Promise<CustomerView | null> {
  const hash = await currentHash()
  if (!hash) return null
  const [row] = await getDb().execute(sql`select private.customer_view(${hash}) as view`)
  return row.view as CustomerView | null
}

export type CustomerTab = PaymentView & { billRequested: boolean; subtotal: number; service: number; total: number; paid: number
  /** Quantas pessoas têm item na conta, e a parte desta. `cashFor` 0 é dinheiro sem troco. */
  people: number; cashFor: number | null; mine: { subtotal: number; service: number; paid: number; due: number } | null
  items: { name: string; quantity: number; cents: number; whole: number }[]
  pix: boolean; charge: ({ cents: number } & ({ kind: 'pix'; code: string | null; qr?: string } | { kind: 'card' })) | null
  /** Desligado pelo dono, o cliente só pede a conta. Sem `publicKey` não há como digitar o cartão. */
  selfPay: boolean; publicKey: string | null; wantsCard: boolean
  /** Só para a sessão que criou a parcela sem resultado: o último código de vínculo dela. */
  link: { id: string | null; state: 'none' | 'active' | 'used' | 'errors' | 'expired' | 'limit' } | null }

export async function customerTab(): Promise<CustomerTab | null> {
  const hash = await currentHash()
  if (!hash) return null
  const [row] = await getDb().execute(sql`select private.customer_tab(${hash}) as tab`)
  const tab = row.tab as CustomerTab | null
  if (tab?.charge?.kind === 'pix' && tab.charge.code) tab.charge.qr = await qrImage(tab.charge.code)
  return tab
}

/** A sessão acabou porque a conta foi paga, e não por tempo. */
export async function justPaid(): Promise<boolean> {
  const hash = await currentHash()
  if (!hash) return false
  const [row] = await getDb().execute(sql`select private.session_paid(${hash}) as paid`)
  return row.paid === true
}

export type Receipt = {
  name: string; legalName: string; cnpj: string | null; address: string; whatsapp: string | null
  spot: string; customer: string | null; at: string; orders: number[]; lines: { name: string; quantity: number; cents: number }[]
  subtotal: number; service: number; total: number
  payments: { method: 'cash' | 'pix' | 'card' | 'credit' | 'debit'; cents: number; received: number | null }[]
}

/** O cupom da conta que este aparelho viu ser paga. */
export async function customerReceipt(): Promise<Receipt | null> {
  const hash = await currentHash()
  if (!hash) return null
  const [row] = await getDb().execute(sql`select private.session_receipt(${hash}) as receipt`)
  return row.receipt as Receipt | null
}

/** Guarda nome e WhatsApp nesta sessão. Sem eles o banco recusa o pedido. */
export async function identify(input: unknown): Promise<'ok' | 'invalid' | 'session'> {
  const hash = await currentHash()
  if (!hash) return 'session'
  const parsed = identityInput.safeParse(input)
  if (!parsed.success) return 'invalid'
  const [row] = await getDb().execute(sql`select private.identify_customer(${hash}, ${parsed.data.name}, ${parsed.data.whatsapp}) as result`)
  return row.result as 'ok' | 'session'
}

const billInput = z.object({ cashFor: z.number().int().min(0).max(100_000_000).nullable(), card: z.boolean().optional(), value: z.number().int().min(1).max(100_000_000).optional() })

/** `cashFor` diz que vai pagar em dinheiro, e com quanto; `card`, que quer a maquininha; sem os dois, só pede a conta. */
export async function requestBill(input: unknown): Promise<'ok' | 'session' | 'bad' | 'off'> {
  const hash = await currentHash()
  if (!hash) return 'session'
  const parsed = billInput.safeParse(input)
  if (!parsed.success) return 'bad'
  const [row] = await getDb().execute(sql`select private.request_bill(${hash}, ${parsed.data.cashFor}, ${parsed.data.card ?? false}, ${parsed.data.value ?? null}::integer) as result`)
  return row.result as 'ok' | 'session' | 'bad'
}

const cancelInput = z.object({ orderId: z.uuid(), reason: z.enum(['mistake', 'late', 'gave_up']) })

/** 'ok': pedido registrado, e a gestão decide. Serve para a mesa e para o delivery. */
export async function askCancel(hash: string | null, input: unknown): Promise<'ok' | 'out' | 'stale' | 'session' | 'bad'> {
  if (!hash) return 'session'
  const parsed = cancelInput.safeParse(input)
  if (!parsed.success) return 'bad'
  const [row] = await getDb().execute(sql`select private.ask_cancel(${hash}, ${parsed.data.orderId}, ${parsed.data.reason}) as result`)
  return row.result as 'ok' | 'out' | 'stale' | 'session' | 'bad'
}

export const itemsInput = z.array(z.object({
  productId: z.uuid(), quantity: z.number().int().min(1).max(20), optionIds: z.array(z.uuid()).max(20),
  doneness: z.enum(DONENESS).nullish(),
})).min(1).max(30)
const orderInput = z.object({ key: z.uuid(), note: z.string().max(200), items: itemsInput })

export type PlaceResult = { number: number } | { error: 'session' | 'invalid' | 'unavailable_item' | 'too_many' | 'closed' | 'doneness' | 'identify' }

/** Repetir com a mesma `key` devolve o mesmo pedido. */
export async function placeOrder(input: unknown): Promise<PlaceResult> {
  const hash = await currentHash()
  if (!hash) return { error: 'session' }
  const parsed = orderInput.safeParse(input)
  if (!parsed.success) return { error: 'invalid' }
  const { key, items, note } = parsed.data
  const [row] = await getDb().execute(sql`
    select private.place_order(${hash}, ${key}::uuid, ${JSON.stringify(items)}::jsonb, ${note}) as result`)
  return row.result as PlaceResult
}
