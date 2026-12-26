import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from '@/db/client'
import { accessToken } from './account'
import { createCardOrder, createPixOrder, MercadoPagoError, orderState, onlineEnabled } from './mercado-pago'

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
  if (started.ready) return { result: data.kind === 'pix' ? 'ok' : 'review' }
  const end = () => getDb().execute(sql`select private.charge_ended(${started.id})`)
  const created = (orderId: string, code: string | null) => getDb().execute(sql`select private.charge_created(${started.id}, ${orderId}, ${code}, ${null})`)
  if (data.cents !== undefined && data.cents !== started.cents) {
    await end()
    return { result: 'changed' }
  }
  let sent = false
  try {
    const token = await accessToken(started.establishment)
    if (!token) throw new Error('conta desconectada')
    const charge = { id: started.id, cents: started.cents }
    if (data.kind === 'pix') {
      const made = await createPixOrder(token, charge)
      await created(made.orderId, made.code)
      return { result: 'ok' }
    }
    sent = true
    // Sem resposta, o mesmo pedido vai de novo: a chave de idempotência impede a segunda cobrança.
    const send = () => createCardOrder(token, charge, data)
    const made = await send().catch((error) => {
      if (error instanceof MercadoPagoError && error.refused) throw error
      return send()
    })
    if (made.state === 'refused') {
      await end()
      return { result: 'refused' }
    }
    await created(made.orderId, null)
    if (made.state === 'review') return { result: 'review' }
    await getDb().execute(sql`select private.charge_paid(${started.id})`)
    return { result: 'ok' }
  } catch (error) {
    const refused = error instanceof MercadoPagoError && error.refused
    console.error('Cobrança não gerada', data.kind, started.establishment, started.id, error instanceof Error ? error.message : '')
    // Cartão enviado e sem resposta pode ter sido cobrado: a cobrança fica aberta e trava outra tentativa.
    if (sent && !refused) return { result: 'unknown' }
    // Nada foi mostrado nem cobrado: essa cobrança não tem como ser paga.
    await end()
    return { result: refused ? 'refused' : 'failed' }
  }
}

/** Pergunta ao Mercado Pago pelas cobranças em aberto. O banco espaça: chamar toda hora não vira excesso de consultas. */
export async function reconcile(where: { establishmentId: string } | { hash: string }): Promise<void> {
  if (!onlineEnabled()) return
  const [est, hash] = 'hash' in where ? [null, where.hash] : [where.establishmentId, null]
  const open = Array.from(await getDb().execute(sql`
    select id, establishment_id, order_id, cents from private.claim_charges(${est}::uuid, ${hash}::text)`)) as
    { id: string; establishment_id: string; order_id: string; cents: number }[]
  if (open.length === 0) return
  const token = await accessToken(open[0].establishment_id)
  if (!token) return
  await Promise.all(open.map(async (c) => {
    try {
      const state = await orderState(token, { id: c.id, orderId: c.order_id, cents: c.cents })
      if (state === 'paid') await getDb().execute(sql`select private.charge_paid(${c.id})`)
      if (state === 'failed') await getDb().execute(sql`select private.charge_failed(${c.id})`)
      if (state === 'ended') await getDb().execute(sql`select private.charge_ended(${c.id})`)
    } catch (error) {
      console.error('Consulta de cobrança falhou', c.id, error instanceof Error ? error.message : '')
    }
  }))
}
