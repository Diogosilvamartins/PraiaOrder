import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from '@/db/client'
import { accessToken } from './account'
import { createCardOrder, createPixOrder, MercadoPagoError, orderState, onlineEnabled } from './mercado-pago'

const input = z.object({ kind: z.enum(['pix', 'card']), /** 0 é só a parte de quem paga. */ parts: z.number().int().min(0).max(3) })

export type PayResult = 'ok' | 'invalid' | 'session' | 'off' | 'waiting' | 'paid' | 'too_many' | 'refused' | 'failed'
type Started = { error: PayResult } | { error?: undefined; id: string; establishment: string; cents: number; ready: boolean; url?: string | null }

/** O valor é do banco. `url` é a página do cartão. Com `order`, cobra aquele pedido de delivery; sem, a comanda da mesa. */
export async function startPayment(hash: string, body: unknown, order?: { id: string; page: string }): Promise<{ result: PayResult; url?: string }> {
  if (!onlineEnabled()) return { result: 'off' }
  const parsed = input.safeParse(body)
  if (!parsed.success) return { result: 'invalid' }
  const { kind, parts } = parsed.data
  const [row] = await getDb().execute(sql`select private.start_charge(${hash}, ${parts}, ${kind}, ${order?.id ?? null}) as r`)
  const started = row.r as Started
  if (started.error !== undefined) return { result: started.error }
  if (started.ready) return { result: 'ok', url: started.url ?? undefined }
  try {
    const token = await accessToken(started.establishment)
    if (!token) throw new Error('conta desconectada')
    const charge = { id: started.id, cents: started.cents }
    const made = kind === 'pix' ? { url: null, ...await createPixOrder(token, charge) }
      : { code: null, ...await createCardOrder(token, charge, order?.page ?? '/mesa') }
    await getDb().execute(sql`select private.charge_created(${started.id}, ${made.orderId}, ${made.code}, ${made.url})`)
    return { result: 'ok', url: made.url ?? undefined }
  } catch (error) {
    // Nada foi mostrado ao cliente: essa cobrança não tem como ser paga.
    await getDb().execute(sql`select private.charge_ended(${started.id})`)
    console.error('Cobrança não gerada', kind, started.establishment, error instanceof Error ? error.message : '')
    return { result: error instanceof MercadoPagoError && error.refused ? 'refused' : 'failed' }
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
