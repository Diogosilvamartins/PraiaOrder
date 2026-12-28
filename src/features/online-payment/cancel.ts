import 'server-only'
import { sql } from 'drizzle-orm'
import { getDb } from '@/db/client'
import { withUser } from '@/db/with-user'
import { accessToken } from './account'
import { safeMessage } from './charges'
import { cancelOrder, MercadoPagoError, onlineEnabled, orderState } from './mercado-pago'
import type { ChargeState } from './order-state'

export type CancelResult = 'ok' | 'paid' | 'waiting' | 'stale' | 'forbidden' | 'bad'
/** O que o banco separou depois de conferir quem pede. */
type Begun = { result: 'go'; attempt: string; charge: string; order: string; cents: number; account: string }
/** O que o Mercado Pago provou. `waiting`: nada, e o valor continua reservado. */
type Proof = 'cancelled' | 'expired' | 'refused' | 'approved' | 'waiting'

const released = (state: ChargeState): state is 'cancelled' | 'expired' | 'refused' => ['cancelled', 'expired', 'refused'].includes(state)

/** Uma tentativa de cancelar, com a própria chave de idempotência. Não repete: quem resolve depois é a conciliação. */
async function ask(token: string, c: Begun): Promise<Proof> {
  try {
    const state = await cancelOrder(token, c.order, c.attempt)
    return released(state) ? state : 'waiting'
  } catch (error) {
    console.error('Cancelamento sem confirmação', c.charge, safeMessage(error))
    if (!(error instanceof MercadoPagoError) || error.status !== 409) return 'waiting'
    const already = error.reason.includes('order_already_canceled')
    // Recusa de cancelar pode ser um Pix que acabou de ser pago. Só a consulta diz.
    if (!already && !error.reason.includes('cannot_cancel_order')) return 'waiting'
    const { state } = await orderState(token, { id: c.charge, orderId: c.order, cents: c.cents, kind: 'pix' })
    if (state === 'approved') return 'approved'
    return already && released(state) ? state : 'waiting'
  }
}

async function prove(establishmentId: string, c: Begun): Promise<Proof> {
  if (!onlineEnabled()) return 'waiting'
  try {
    const token = await accessToken(establishmentId, c.account)
    return token ? await ask(token, c) : 'waiting'
  } catch (error) {
    console.error('Cancelamento sem confirmação', c.charge, safeMessage(error))
    return 'waiting'
  }
}

/**
 * Cancela um Pix em aberto a pedido de dono ou gerente. O banco autoriza, a chamada ao Mercado Pago acontece
 * fora de transação e o banco grava o que foi provado.
 */
export async function cancelPix(userId: string, establishmentId: string, chargeId: string, reason: string | null): Promise<CancelResult> {
  const begun = await withUser(userId, async (tx) => (await tx.execute(sql`
    select public.begin_pix_cancel(${establishmentId}::uuid, ${chargeId}::uuid, ${reason}) as r`))[0].r as
    Begun | { result: Exclude<CancelResult, 'ok'> })
  if (begun.result !== 'go') return begun.result
  const proof = await prove(establishmentId, begun)
  const [row] = await getDb().execute(sql`select private.finish_pix_cancel(${begun.attempt}, ${proof}) as r`)
  return row.r as CancelResult
}
