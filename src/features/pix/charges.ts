import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from '@/db/client'
import { accessToken } from './account'
import { createPixOrder, orderState, pixEnabled } from './mercado-pago'

const input = z.object({ parts: z.number().int().min(1).max(3), email: z.email().max(200) })

export type PixResult = 'ok' | 'invalid' | 'session' | 'off' | 'waiting' | 'paid' | 'too_many' | 'failed'
type Started = { error: PixResult } | { error?: undefined; id: string; establishment: string; cents: number; ready: boolean }

/** O valor é do banco. O e-mail é exigência do Mercado Pago: vai só para ele, não é guardado aqui. */
export async function startPix(hash: string, body: unknown): Promise<PixResult> {
  if (!pixEnabled()) return 'off'
  const parsed = input.safeParse(body)
  if (!parsed.success) return 'invalid'
  const [row] = await getDb().execute(sql`select private.start_charge(${hash}, ${parsed.data.parts}) as r`)
  const started = row.r as Started
  if (started.error !== undefined) return started.error
  if (started.ready) return 'ok'
  try {
    const token = await accessToken(started.establishment)
    if (!token) throw new Error('conta desconectada')
    const { orderId, code } = await createPixOrder(token, { id: started.id, cents: started.cents, email: parsed.data.email })
    await getDb().execute(sql`select private.charge_created(${started.id}, ${orderId}, ${code})`)
    return 'ok'
  } catch (error) {
    // O código nunca foi mostrado a ninguém: essa cobrança não tem como ser paga.
    await getDb().execute(sql`select private.charge_ended(${started.id})`)
    console.error('Pix não gerado', started.establishment, error instanceof Error ? error.message : '')
    return 'failed'
  }
}

/** Pergunta ao Mercado Pago pelos Pix em aberto. O banco espaça: chamar toda hora não vira excesso de consultas. */
export async function reconcile(where: { establishmentId: string } | { hash: string }): Promise<void> {
  if (!pixEnabled()) return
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
      if (state === 'ended') await getDb().execute(sql`select private.charge_ended(${c.id})`)
    } catch (error) {
      console.error('Consulta de Pix falhou', c.id, error instanceof Error ? error.message : '')
    }
  }))
}
