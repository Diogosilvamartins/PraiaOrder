import 'server-only'
import { sql } from 'drizzle-orm'
import { getDb } from '@/db/client'
import { withUser } from '@/db/with-user'
import { accessToken } from './account'
import { onlineEnabled, orderState, sendRefund, type RefundOrder } from './mercado-pago'

type Charge = { id: string; at: string; kind: 'pix' | 'card'; code: string; total: number; previous: number }
type Entry = Charge & {
  state: 'pending' | 'sending' | 'confirmed' | 'changed' | 'failed' | 'rejected'
  cents: number; requester: string | null; reviewer: string | null; reason: string; decision: string | null
  decided: string | null; finished: string | null; sold: string
}
export type RefundPanel = { charges: Charge[]; history: Entry[] }
export async function refundPanel(user: string, est: string) {
  return withUser(user, async (tx) => (await tx.execute(sql`select public.refund_panel(${est}) as panel`))[0].panel as RefundPanel | null)
}

type Outcome = 'ok' | 'stale' | 'bad' | 'forbidden' | 'waiting' | 'refund_failed'
type Claim = RefundOrder & { account: string; result: 'approve' | 'check' }

export async function requestRefund(user: string, est: string, id: string, cents: number, previous: number, reason: string) {
  return withUser(user, async (tx) => (await tx.execute(sql`
    select public.ask_order_refund(${est},${id},${cents}::integer,${previous}::integer,${reason}) as r`))[0].r as Outcome)
}

export async function reviewRefund(user: string, est: string, id: string, choice: string, reason: string): Promise<Outcome> {
  const c = await withUser(user, async (tx) => (await tx.execute(sql`
    select public.review_order_refund(${est},${id},${choice},${reason}) as r`))[0].r as Claim | { result: Outcome })
  if (!('orderId' in c)) return c.result
  const db = getDb()
  const failed = async () => {
    await db.execute(sql`select private.refund_not_sent(${id})`)
    return 'refund_failed' as const
  }
  const token = onlineEnabled() ? await accessToken(est, c.account).catch(() => null) : null
  if (!token) return c.result === 'approve' ? failed() : 'waiting'
  if (c.result === 'approve') {
    // sendRefund só propaga falhas da consulta anterior ao envio.
    const result = await sendRefund(token, c, id).catch(() => 'failed')
    if (result === 'failed') return failed()
  }
  try {
    const found = await orderState(token, c)
    const total = found.state === 'refunded' ? c.cents : found.refunded
    if (total === null || total <= c.previous) return 'waiting'
    await db.execute(sql`select private.charge_returned(${c.id}, ${total}::integer, ${total === c.cents}, 'on_demand')`)
    const panel = await refundPanel(user, est)
    return panel?.history.some((r) => r.id === id && r.state === 'confirmed') ? 'ok' : 'waiting'
  } catch {
    return 'waiting'
  }
}
