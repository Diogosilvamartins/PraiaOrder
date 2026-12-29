import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'
import { getDb } from '@/db/client'
import { accessToken } from './account'
import { createCardOrder, createPixOrder, MercadoPagoError, orderState, onlineEnabled, searchOrders, type OrderFacts } from './mercado-pago'
import type { ChargeKind, ChargeState } from './order-state'

/** Quem pediu a consulta, como fica no histórico. */
type Asked = 'screen' | 'on_demand' | 'scheduler' | 'webhook'

const parts = z.number().int().min(0).max(3).default(1) // 0 é só a parte de quem paga.
/** O valor que a pessoa digitou e viu na tela: se não der para cobrar exatamente ele, nada é cobrado. */
const cents = z.number().int().min(1).max(100_000_000)
/** Identifica a tentativa na tela: repetir com a mesma devolve o resultado dela, sem cobrar de novo. */
const key = z.uuid().optional()
const input = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pix'), parts, cents: cents.optional(), key }),
  z.object({
    kind: z.literal('card'), parts, cents, key,
    token: z.string().min(8).max(200), method: z.string().regex(/^[a-z_]{2,30}$/), type: z.enum(['credit_card', 'debit_card']),
    document: z.object({ type: z.enum(['CPF', 'CNPJ']), number: z.string().regex(/^[0-9A-Z]{11,14}$/) }).optional(),
  }),
])

export type PayResult = 'ok' | 'invalid' | 'session' | 'off' | 'waiting' | 'paid' | 'too_many' | 'refused' | 'failed' | 'changed' | 'review' | 'unknown'
type Started = { error: PayResult } | { error?: undefined; id: string; establishment: string; cents: number; ready: boolean
  /** A `key` já tinha uma cobrança: `state` é como ela está. */
  repeat?: boolean; state?: ChargeState | 'creating' | 'not_sent' | 'not_charged' | null }

/** O resultado de um pedido repetido, pelo estado da cobrança original. Com crédito, nunca convida a pagar de novo. */
function repeated(kind: ChargeKind, { state }: Extract<Started, { error?: undefined }>): PayResult {
  switch (state) {
    case 'approved': case 'partially_refunded': case 'disputed': case 'dispute_closed': case 'waiting_pix': return 'ok'
    case 'in_review': return kind === 'card' ? 'review' : 'unknown'
    case 'uncertain': return 'unknown'
    // O primeiro envio ainda está em andamento.
    case 'creating': return 'waiting'
    case 'refused': case 'cancelled': case 'expired': case 'not_charged': return 'refused'
    default: return 'failed'
  }
}

/**
 * Grava o que se sabe da cobrança. Quem decide se a transição vale é o banco.
 * Estorno parcial e contestação precisam dos dados da ordem: sem eles, a cobrança fica incerta até a consulta.
 */
async function move(id: string, state: ChargeState | 'not_sent', origin: 'send' | Asked,
  { reason = null, orderId = null, code = null }: { reason?: string | null; orderId?: string | null; code?: string | null } = {}) {
  const to = state === 'partially_refunded' || state === 'disputed' || state === 'dispute_closed' ? 'uncertain' : state
  await getDb().execute(sql`select private.move_charge(${id}, ${to}, ${origin}, ${reason}, ${orderId}, ${code})`)
  return to
}

/** O que a consulta achou. Estorno e contestação têm regras próprias no banco, que repetir não duplica. */
async function apply(c: Unresolved, found: OrderFacts, origin: Asked, code: string | null = null) {
  switch (found.state) {
    case 'refunded': case 'partially_refunded':
      await getDb().execute(sql`select private.charge_returned(${c.id}, ${found.refunded}::integer, ${found.state === 'refunded'}, ${origin})`)
      return
    case 'disputed': case 'dispute_closed':
      // A consulta foi feita com a chave da conta que gerou a cobrança, do estabelecimento dela.
      await getDb().execute(sql`select private.charge_disputed(${c.id}, ${found.detail ?? null}, ${c.establishment_id}::uuid,
        ${found.account}, ${found.cents}::integer, ${found.orderId}, ${found.reference}, ${found.approvedAt}::timestamptz, ${origin})`)
      return
    default:
      await move(c.id, found.state, origin, { orderId: found.orderId, code: found.state === 'waiting_pix' ? code : null })
  }
}

const returnedOrContested: ChargeState[] = ['refunded', 'partially_refunded', 'disputed', 'dispute_closed']

/** Só o código e a mensagem que nós mesmos montamos: erro do banco repete os parâmetros, que incluem o código Pix. */
export function safeMessage(error: unknown): string {
  if (error instanceof MercadoPagoError) return error.message
  if (!(error instanceof Error)) return ''
  return (error.cause as { code?: string } | undefined)?.code ?? error.name
}

const ended: ChargeState[] = ['refused', 'cancelled', 'expired']

/** Recusa da própria chave, e não do pedido: a cobrança segue reservada e o dono é avisado. */
const keyRejected = (error: unknown) => error instanceof MercadoPagoError && (error.status === 401 || error.status === 403)
const markKey = (establishment: string, account: string | null, rejected: boolean) =>
  getDb().execute(sql`select private.key_checked(${establishment}, ${account}, ${rejected})`)

/** O valor é do banco. Com `order`, cobra aquele pedido de delivery; sem, a comanda da mesa. */
export async function startPayment(hash: string, body: unknown, order?: { id: string }): Promise<{ result: PayResult }> {
  if (!onlineEnabled()) return { result: 'off' }
  const parsed = input.safeParse(body)
  if (!parsed.success) return { result: 'invalid' }
  const data = parsed.data
  const [row] = await getDb().execute(sql`select private.start_charge(${hash}, ${data.parts}, ${data.kind}, ${order?.id ?? null}::uuid, ${data.cents ?? null}::integer, ${data.key ?? null}::uuid) as r`)
  return sendPayment(data, row.r as Started)
}

/** O operador nunca fornece o estabelecimento do recebedor, o valor efetivo ou o identificador da cobrança. */
export async function startPdvPayment(userId: string, est: string, sale: string, body: unknown): Promise<{ result: PayResult }> {
  if (!onlineEnabled()) return { result: 'off' }
  const parsed = input.safeParse(body)
  if (!parsed.success || !parsed.data.key || !parsed.data.cents || !z.uuid().safeParse(sale).success || !z.uuid().safeParse(est).success)
    return { result: 'invalid' }
  const data = parsed.data
  const [row] = await withUser(userId, (tx) => tx.execute(sql`select public.pdv_checkout(
    ${est}, ${sale}, ${data.kind}, ${data.cents}, ${data.key}) as r`))
  return sendPayment(data, row.r as Started)
}

// A transação da reserva já terminou antes de chamar o Mercado Pago.
async function sendPayment(data: z.infer<typeof input>, started: Started): Promise<{ result: PayResult }> {
  if (started.error !== undefined) return { result: started.error }
  if (started.repeat) return { result: repeated(data.kind, started) }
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
    if (keyRejected(error)) await markKey(started.establishment, null, true).catch(log)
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

export type Unresolved = {
  id: string; establishment_id: string; order_id: string | null; cents: number; kind: ChargeKind; created_at: string; mp_user_id: string
}

/** Sem número da ordem: procura pela referência. Nada achado não muda nada. */
async function search(token: string, c: Unresolved, origin: Asked) {
  const found = await searchOrders(token, { id: c.id, cents: c.cents, kind: c.kind, createdAt: new Date(c.created_at) })
  const matched = found.filter((o) => !o.stray)
  // Contestação de outro valor: nunca vira a ordem da cobrança, só a marca para conferir.
  if (matched.length === 0) {
    if (found.length > 0) await apply(c, found[0], origin)
    return
  }
  const orders = JSON.stringify(matched.map((o) => ({ id: o.orderId, state: o.state })))
  const [row] = await getDb().execute(sql`select private.charge_found(${c.id}, ${orders}::jsonb, ${origin}) as r`)
  // Mais de uma ordem para a mesma referência: o banco já decidiu. A única, devolvida ou contestada, ainda segue.
  if (row.r === true && !(matched.length === 1 && returnedOrContested.includes(matched[0].state))) return
  await apply(c, matched[0], origin, matched[0].code)
}

/**
 * As cobranças de um estabelecimento, todas com a chave da conta que as gerou. Falha numa não impede as outras.
 * Devolve quantas falharam.
 */
async function ask(charges: Unresolved[], origin: Asked): Promise<number> {
  const [{ establishment_id: establishment, mp_user_id: account }] = charges
  let token: string | null
  try {
    token = await accessToken(establishment, account)
  } catch (error) {
    console.error('Consulta de cobrança sem chave', establishment, safeMessage(error))
    return charges.length
  }
  if (!token) return charges.length
  const checked = (id: string, ok: boolean, retryAfter: number | null = null) =>
    getDb().execute(sql`select private.charge_checked(${id}, ${ok}, ${retryAfter}::integer)`)
  let failed = 0
  let rejected = false
  await Promise.all(charges.map(async (c) => {
    try {
      // Prova de recusa, cancelamento ou expiração encerra nesta mesma consulta.
      if (c.order_id) await apply(c, await orderState(token, { id: c.id, orderId: c.order_id, cents: c.cents, kind: c.kind }), origin)
      else await search(token, c, origin)
      await checked(c.id, true)
    } catch (error) {
      failed++
      rejected ||= keyRejected(error)
      console.error('Consulta de cobrança falhou', c.id, safeMessage(error))
      const retryAfter = error instanceof MercadoPagoError ? error.retryAfter : undefined
      await checked(c.id, false, retryAfter ?? null).catch((failure) => console.error('Consulta de cobrança sem registro', c.id, safeMessage(failure)))
    }
  }))
  // Uma recusa basta; sem nenhuma, uma resposta aceita encerra o aviso.
  if (rejected || failed < charges.length) {
    await markKey(establishment, account, rejected).catch((failure) => console.error('Chave sem registro', establishment, safeMessage(failure)))
  }
  return failed
}

/** Consulta cobranças já separadas pelo banco. Devolve quantas falharam. */
async function consult(open: Unresolved[], origin: Asked): Promise<number> {
  const byPlace = Object.values(Object.groupBy(open, (c) => c.establishment_id))
  const failed = await Promise.all(byPlace.map((charges) => ask(charges!, origin)))
  return failed.reduce((sum, n) => sum + n, 0)
}

const stateOf = async (id: string) => {
  const [row] = await getDb().execute(sql`select private.charge_state(${id}) as r`)
  return row.r as string | null
}

/** Cobranças que o agendador separou, com o estado de antes da consulta. Diz quantas mudaram e de quem. */
export async function reconcileScheduled(claimed: (Unresolved & { state: string })[]) {
  const failed = await consult(claimed, 'scheduler')
  const now = await Promise.all(claimed.map((c) => stateOf(c.id)))
  const changed = claimed.filter((c, i) => now[i] !== c.state)
  return { failed, changed: changed.length, establishments: changed.map((c) => c.establishment_id) }
}

/**
 * A cobrança de um aviso do webhook, respeitando os 6 s e o `Retry-After`. Devolve se o estado mudou.
 * Sem consulta agora, o aviso segue pendente para o agendador e as telas.
 */
export async function reconcileNotice({ charge_id: id, establishment_id: est }: { charge_id: string; establishment_id: string }): Promise<boolean> {
  if (!onlineEnabled()) return false
  const open = Array.from(await getDb().execute(sql`
    select * from private.claim_unresolved(${est}::uuid, null::text, ${id}::uuid, false, 1)`)) as Unresolved[]
  if (open.length === 0) return false
  const before = await stateOf(id)
  await consult(open, 'webhook')
  return await stateOf(id) !== before
}

export type Consulted = { checked: number; resolved: number; failed: number }

/** "Conciliar agora": as cobranças que `claim_now` separou depois de conferir o papel. */
export async function reconcileNow(claimed: Unresolved[]): Promise<Consulted> {
  if (!onlineEnabled() || claimed.length === 0) return { checked: 0, resolved: 0, failed: 0 }
  const states = () => Promise.all(claimed.map((c) => stateOf(c.id)))
  const before = await states()
  const failed = await consult(claimed, 'on_demand')
  const open: (string | null)[] = ['creating', 'waiting_pix', 'in_review', 'uncertain']
  // Resolvida é a que mudou para um resultado: o "não cobrado" em acompanhamento que continua igual não conta.
  const resolved = (await states()).filter((state, i) => state !== before[i] && !open.includes(state)).length
  return { checked: claimed.length, resolved, failed }
}

/**
 * Pergunta ao Mercado Pago pelas cobranças não resolvidas, pelo número da ordem ou pela referência.
 * O banco espaça: chamar toda hora não vira excesso de consultas. Nenhuma transação fica aberta durante a chamada.
 */
export async function reconcile(where: { establishmentId: string } | { hash: string }): Promise<void> {
  if (!onlineEnabled()) return
  const [est, hash] = 'hash' in where ? [null, where.hash] : [where.establishmentId, null]
  const open = Array.from(await getDb().execute(sql`
    select * from private.claim_unresolved(${est}::uuid, ${hash}::text, null::uuid, false, 5)`)) as Unresolved[]
  await consult(open, 'screen')
}
