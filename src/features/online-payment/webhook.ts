import 'server-only'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from '@/db/client'
import { safeMessage } from './charges'

/** O aviso do Mercado Pago tem poucas centenas de bytes. */
export const BODY_LIMIT = 16_384
/** Quanto os recusados se juntam antes de uma gravação. */
const FLUSH_MS = 2_000
const LOG_EVERY_MS = 60_000

/**
 * CT-02: HMAC-SHA256 de `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`, com o par ausente omitido,
 * como no SDK oficial. A idade de `ts` não é conferida: a unidade dele não está confirmada.
 */
export function signatureRejection(
  { signature, requestId, dataId }: { signature: string | null; requestId: string | null; dataId: string | null }, secret: string,
) {
  if (!secret) return 'missing_secret'
  if (!signature?.trim()) return 'missing_signature'
  const parts = new Map(signature.split(',').map((part) => {
    const at = part.indexOf('=')
    return [part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim()] as const
  }))
  const ts = parts.get('ts'), v1 = parts.get('v1')
  if (!ts || !/^\d+$/.test(ts)) return 'invalid_ts'
  if (!v1 || !/^[0-9a-f]{64}$/i.test(v1)) return 'invalid_v1'
  const id = dataId?.trim(), request = requestId?.trim()
  const manifest = `${id ? `id:${id};` : ''}${request ? `request-id:${request};` : ''}ts:${ts};`
  const matches = timingSafeEqual(createHmac('sha256', secret).update(manifest).digest(), Buffer.from(v1, 'hex'))
  if (matches) return null
  // A ausência de um campo só contextualiza uma divergência. Pares omitidos são válidos.
  if (!id && !request) return 'mismatch_no_ids'
  if (!id) return 'mismatch_no_data_id'
  if (!request) return 'mismatch_no_request_id'
  return 'mismatch'
}

/** O corpo como texto, ou `null` acima do limite, sem ler o resto. */
export async function readBody(request: Request, limit = BODY_LIMIT): Promise<string | null> {
  if (Number(request.headers.get('content-length')) > limit) return null
  const reader = request.body?.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** Só o que localiza a cobrança. Situação e valor do corpo nunca são lidos. Campo estranho conta como ausente. */
const notice = z.object({
  type: z.string().optional().catch(undefined),
  user_id: z.coerce.string().max(100).optional().catch(undefined),
  data: z.object({ external_reference: z.string().max(100).optional().catch(undefined) }).optional().catch(undefined),
})

export type Noticed = { charge_id: string; establishment_id: string }

/** Grava o aviso já autenticado. Devolve a cobrança a consultar; nada para outro tópico ou cobrança desconhecida. */
export async function registerNotice(dataId: string | null, text: string): Promise<Noticed | null> {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = notice.safeParse(json)
  if (!parsed.success || parsed.data.type !== 'order') return null
  const { user_id: account, data } = parsed.data
  const [row] = await getDb().execute(sql`select * from private.save_notice(
    ${dataId?.trim().slice(0, 100) || null}, ${data?.external_reference ?? null}, ${account ?? null})`)
  return (row as Noticed | undefined) ?? null
}

// Soma desta instância. O teto que vale é o do banco; aqui só se evitam idas inúteis a ele.
let pending = 0
let flushing = false
let fullHour = ''
let unlogged = 0
let loggedAt = 0
type Rejection = NonNullable<ReturnType<typeof signatureRejection>>
let reasons: Partial<Record<Rejection, number>> = {}

/**
 * Soma 1 recusado em memória. Quando não há gravação a caminho, devolve a tarefa que grava o lote,
 * para rodar depois da resposta; senão, `null`. O log agrega por motivo sem repetir falhas de gravação.
 */
export function countRejected(reason: Rejection, wait = FLUSH_MS): (() => Promise<void>) | null {
  reasons[reason] = (reasons[reason] ?? 0) + 1
  pending++
  unlogged++
  if (flushing) return null
  flushing = true
  return async () => {
    await new Promise((resolve) => setTimeout(resolve, wait))
    const quantity = pending
    pending = 0
    flushing = false
    if (Date.now() - loggedAt >= LOG_EVERY_MS) {
      console.warn('Aviso do Mercado Pago recusado', 401, unlogged, reasons)
      reasons = {}
      unlogged = 0
      loggedAt = Date.now()
    }
    const hour = new Date().toISOString().slice(0, 13)
    if (fullHour === hour) return
    try {
      const [row] = await getDb().execute(sql`select private.count_rejects(${quantity}::integer) as r`)
      if (!row.r) fullHour = hour
    } catch (error) {
      pending += quantity
      console.error('Recusados sem registro', safeMessage(error))
    }
  }
}
