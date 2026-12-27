import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from '@/db/client'
import { accessToken } from './account'
import { createCardOrder, createPixOrder, MercadoPagoError, orderState, onlineEnabled } from './mercado-pago'
import type { ChargeKind, ChargeState } from './order-state'

const parts = z.number().int().min(0).max(3).default(1) // 0 é só a parte de quem paga.
/** O valor que a pessoa digitou e viu na tela: se não der para cobrar exatamente ele, nada é cobrado. */
const cents = z.number().int().min(1).max(100_000_000)
const input = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pix'), parts, cents: cents.optional() }),
  z.object({
    kind: z.literal('card'), parts, cents,
    token: z.string().min(8).max(200), method: z.string().regex(/^[a-z_]{2,30}$/), type: z.enum(['credit_card', 'debit_card']),
    document: z.object({ type: z.enum(['CPF', 'CNPJ']), number: z.string().regex(/^[0-9A-Z]{11,14}$/) }).optional(),
  }),
])

export type PayResult = 'ok' | 'invalid' | 'session' | 'off' | 'waiting' | 'paid' | 'too_many' | 'refused' | 'failed' | 'changed' | 'review' | 'unknown'
type Started = { error: PayResult } | { error?: undefined; id: string; establishment: string; cents: number; ready: boolean }

/**
 * Grava o que se sabe da cobrança. Quem decide se a transição vale é o banco.
 * Estorno parcial ou contestação de cobrança sem pagamento não aprova nem libera: fica incerta e marcada.
 */
async function move(id: string, state: ChargeState | 'not_sent', origin: 'send' | 'screen',
  { reason = null, orderId = null, code = null }: { reason?: string | null; orderId?: string | null; code?: string | null } = {}) {
  const flag = state === 'partially_refunded' ? 'partially_refunded' : state === 'disputed' || state === 'dispute_closed' ? 'charged_back' : null
  const to = flag ? 'uncertain' : state
  await getDb().execute(sql`select private.move_charge(${id}, ${to}, ${origin}, ${flag ?? reason}, ${orderId}, ${code})`)
  return to
}

/** Só o código e a mensagem que nós mesmos montamos: erro do banco repete os parâmetros, que incluem o código Pix. */
function safeMessage(error: unknown): string {
  if (error instanceof MercadoPagoError) return error.message
  if (!(error instanceof Error)) return ''
  return (error.cause as { code?: string } | undefined)?.code ?? error.name
}

const ended: ChargeState[] = ['refused', 'cancelled', 'expired']

/** O valor é do banco. Com `order`, cobra aquele pedido de delivery; sem, a comanda da mesa. */
export async function startPayment(hash: string, body: unknown, order?: { id: string }): Promise<{ result: PayResult }> {
  if (!onlineEnabled()) return { result: 'off' }
  const parsed = input.safeParse(body)
  if (!parsed.success) return { result: 'invalid' }
  const data = parsed.data
  const [row] = await getDb().execute(sql`select private.start_charge(${hash}, ${data.parts}, ${data.kind}, ${order?.id ?? null}::uuid, ${data.cents ?? null}::integer) as r`)
  const started = row.r as Started
  if (started.error !== undefined) return { result: started.error }
  // Cobrança que já existe: o Pix é o mesmo QR; o cartão está em análise, e cobrar outro seria pagar duas vezes.
  if (started.ready) {
    const [current] = await getDb().execute(sql`select private.charge_state(${started.id}) as r`)
    if (current.r === 'uncertain') return { result: 'unknown' }
    return { result: data.kind === 'pix' ? 'ok' : 'review' }
  }
  const log = (error: unknown) => console.error('Cobrança sem confirmação', data.kind, started.establishment, started.id, safeMessage(error))
  if (data.cents !== undefined && data.cents !== started.cents) {
    await move(started.id, 'not_sent', 'send')
    return { result: 'changed' }
  }
  let token: string | null = null
  try {
    token = await accessToken(started.establishment)
    if (!token) log(new MercadoPagoError('conta', 0, 'conta desconectada'))
  } catch (error) {
    log(error)
  }
  // Nada saiu daqui: não há o que ter sido cobrado.
  if (!token) {
    await move(started.id, 'not_sent', 'send')
    return { result: 'failed' }
  }
  const charge = { id: started.id, cents: started.cents }
  // Um envio só. Sem resposta, quem resolve é a conciliação: reenviar não garante que não cobre duas vezes.
  let orderId: string | null = null
  try {
    const made = data.kind === 'pix' ? await createPixOrder(token, charge) : { ...await createCardOrder(token, charge, data), code: null }
    orderId = made.orderId
    const state = await move(started.id, made.state, 'send', { orderId, code: made.state === 'waiting_pix' ? made.code : null })
    if (state === 'approved' || state === 'waiting_pix') return { result: 'ok' }
    if (ended.includes(made.state)) return { result: 'refused' }
    if (state === 'in_review' && data.kind === 'card') return { result: 'review' }
    return { result: state === 'refunded' ? 'failed' : 'unknown' }
  } catch (error) {
    log(error)
    const status = error instanceof MercadoPagoError ? error.status : null
    // 402 no único envio é a prova de que nada foi cobrado.
    if (error instanceof MercadoPagoError && error.refused) {
      await move(started.id, 'refused', 'send', { reason: 'http_402' })
      return { result: 'refused' }
    }
    // Se nem isto gravar, a cobrança fica em criação, que após 60 s é lida como incerta.
    await move(started.id, 'uncertain', 'send', { reason: status === null ? 'no_response' : `http_${status}`, orderId }).catch(log)
    return { result: 'unknown' }
  }
}

/** Pergunta ao Mercado Pago pelas cobranças em aberto. O banco espaça: chamar toda hora não vira excesso de consultas. */
export async function reconcile(where: { establishmentId: string } | { hash: string }): Promise<void> {
  if (!onlineEnabled()) return
  const [est, hash] = 'hash' in where ? [null, where.hash] : [where.establishmentId, null]
  const open = Array.from(await getDb().execute(sql`
    select id, establishment_id, order_id, cents, kind from private.claim_charges_with_kind(${est}::uuid, ${hash}::text)`)) as
    { id: string; establishment_id: string; order_id: string; cents: number; kind: ChargeKind }[]
  if (open.length === 0) return
  const token = await accessToken(open[0].establishment_id)
  if (!token) return
  await Promise.all(open.map(async (c) => {
    try {
      // Prova de recusa, cancelamento ou expiração encerra nesta mesma consulta.
      await move(c.id, await orderState(token, { id: c.id, orderId: c.order_id, cents: c.cents, kind: c.kind }), 'screen')
    } catch (error) {
      console.error('Consulta de cobrança falhou', c.id, safeMessage(error))
    }
  }))
}
