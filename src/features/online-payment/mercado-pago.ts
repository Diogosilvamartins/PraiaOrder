import 'server-only'
import { z } from 'zod'
import { env } from '@/env'
import { chargeState, type ChargeKind, type ChargeState } from './order-state'

/**
 * `refused`: o Mercado Pago processou e recusou (402). Tentar de novo igual não costuma resolver.
 * Qualquer outro erro, inclusive 200 ou 201 com corpo ilegível, não prova que a ordem não foi criada.
 */
export class MercadoPagoError extends Error {
  constructor(path: string, readonly status: number, readonly reason: string, readonly retryAfter?: number) {
    super(`Mercado Pago ${path}: http ${status}${reason && ` (${reason})`}`)
    this.refused = status === 402
  }
  readonly refused: boolean
}

/** Segundos pedidos em `Retry-After`, que vem como número ou como data. */
function retryAfterOf(response: Response): number | undefined {
  const value = response.headers.get('retry-after')
  if (!value) return undefined
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000)
  return seconds >= 0 ? seconds : undefined
}

/** Só o motivo da recusa. Palavras com @ ou número ficam de fora: podem ser e-mail, chave ou identificador. */
async function reasonOf(response: Response): Promise<string> {
  const found = new Set<string>()
  const visit = (value: unknown, key: string) => {
    if (typeof value === 'string') {
      if (['code', 'status_detail', 'message', 'details'].includes(key)) {
        found.add(value.split(/\s+/).filter((word) => /^[\p{L}_.,:;'"()-]+$/u.test(word)).join(' ').slice(0, 120))
      }
    } else if (Array.isArray(value)) value.forEach((item) => visit(item, key))
    else if (value && typeof value === 'object') Object.entries(value).forEach(([k, v]) => visit(v, k))
  }
  try { visit(await response.json(), '') } catch { /* sem corpo legível, fica só o código HTTP */ }
  return [...found].filter(Boolean).join(' | ').slice(0, 400)
}

/** Só este arquivo fala com o Mercado Pago. Erros levam o código HTTP e o motivo, nunca a resposta inteira nem as chaves. */
async function call<T>(path: string, schema: z.ZodType<T>, init: RequestInit, ms = 8_000): Promise<T> {
  const response = await fetch(`${env().MP_API_URL}${path}`, { ...init, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(ms) })
  const route = path.split('?')[0].split('/').slice(0, 3).join('/')
  if (!response.ok) throw new MercadoPagoError(route, response.status, await reasonOf(response), retryAfterOf(response))
  try {
    return schema.parse(await response.json())
  } catch {
    // A mensagem original pode repetir um trecho do corpo: fica de fora.
    throw new MercadoPagoError(route, response.status, 'corpo ilegível')
  }
}

export const onlineEnabled = () => !!env().MP_CLIENT_ID && !!env().MP_CLIENT_SECRET
export const redirectUri = () => new URL('/mercado-pago/retorno', env().APP_URL).href

export function authorizationUrl(state: string, challenge: string): string {
  const url = new URL('https://auth.mercadopago.com/authorization')
  url.search = new URLSearchParams({
    client_id: env().MP_CLIENT_ID ?? '', response_type: 'code', platform_id: 'mp', state,
    redirect_uri: redirectUri(), code_challenge: challenge, code_challenge_method: 'S256',
  }).toString()
  return url.href
}

const tokens = z.object({
  access_token: z.string().min(1), refresh_token: z.string().min(1), user_id: z.coerce.string(), expires_in: z.number().positive(),
  /** A chave que o navegador do cliente usa para cifrar o cartão. Não é segredo. */
  public_key: z.string().min(1).max(200).optional(),
})
export type Tokens = z.infer<typeof tokens>

const token = (grant: Record<string, string>) => call('/oauth/token', tokens, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ client_id: env().MP_CLIENT_ID, client_secret: env().MP_CLIENT_SECRET, ...grant }),
})

export const exchangeCode = (code: string, verifier: string) =>
  token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri() })
export const renew = (refreshToken: string) => token({ grant_type: 'refresh_token', refresh_token: refreshToken })

const amount = (cents: number) => (cents / 100).toFixed(2)

// O Mercado Pago exige um e-mail em toda cobrança. Vai um endereço nosso, que não recebe mensagens, e o cliente não digita nada.
const payer = (chargeId: string) => ({ email: `cliente-${chargeId}@${new URL(env().APP_URL).hostname}` })

/** A ordem devolvida no envio. Referência e valor, quando vêm, têm de ser os da cobrança. */
const sent = (charge: { id: string; cents: number }) => z.object({
  id: z.string().min(1), status: z.string(), status_detail: z.string().optional(),
  external_reference: z.literal(charge.id).optional(),
  total_amount: z.coerce.string().refine((value) => Number(value) === charge.cents / 100).optional(),
  transactions: z.object({ payments: z.array(z.object({ payment_method: z.object({ qr_code: z.string().min(1).optional() }).optional() })) }).optional(),
})

const order = <T>(accessToken: string, chargeId: string, schema: z.ZodType<T>, body: object, ms?: number) => call('/v1/orders', schema, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}`, 'X-Idempotency-Key': chargeId },
  body: JSON.stringify({ type: 'online', processing_mode: 'automatic', external_reference: chargeId, ...body }),
}, ms)

const codeOf = (made: z.infer<ReturnType<typeof sent>>) => made.transactions?.payments[0]?.payment_method?.qr_code

export async function createPixOrder(accessToken: string, charge: { id: string; cents: number }) {
  // Aguardando pagamento sem o código não tem como ser pago: conta como corpo ilegível.
  const schema = sent(charge).refine((made) => chargeState(made.status, made.status_detail, 'pix') !== 'waiting_pix' || !!codeOf(made))
  const made = await order(accessToken, charge.id, schema, {
    total_amount: amount(charge.cents), payer: payer(charge.id),
    transactions: { payments: [{ amount: amount(charge.cents), payment_method: { id: 'pix', type: 'bank_transfer' }, expiration_time: 'PT30M' }] },
  })
  return { orderId: made.id, state: chargeState(made.status, made.status_detail, 'pix'), code: codeOf(made) ?? null }
}

/** O cartão já cifrado pelo formulário do Mercado Pago na tela do cliente: o número nunca passa por aqui. */
export type CardData = { token: string; method: string; type: 'credit_card' | 'debit_card'; document?: { type: string; number: string } }

/** À vista. */
export async function createCardOrder(accessToken: string, charge: { id: string; cents: number }, card: CardData) {
  const made = await order(accessToken, charge.id, sent(charge), {
    total_amount: amount(charge.cents),
    payer: { ...payer(charge.id), ...(card.document && { identification: card.document }) },
    transactions: { payments: [{ amount: amount(charge.cents), payment_method: { id: card.method, type: card.type, token: card.token, installments: 1 } }] },
  }, 12_000)
  return { orderId: made.id, state: chargeState(made.status, made.status_detail, 'card') }
}

const status = z.object({
  id: z.string(), status: z.string(), status_detail: z.string().optional(),
  external_reference: z.string(), total_amount: z.coerce.string(),
})

// GET por id: https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/payment-management/refunds-cancellations
const refundProof = z.object({
  payments: z.array(z.object({ id: z.string().trim().min(1) })).length(1),
  refunds: z.array(z.object({
    id: z.string().trim().min(1), transaction_id: z.string().trim().min(1),
    amount: z.string().regex(/^\d{1,8}(?:\.\d{1,2})?$/), status: z.literal('processed'),
  })).min(1),
})

/** Só a soma confirmada para o pagamento único da ordem. Prova incompleta fica para conferência. */
function refundedCents(transactions: unknown, total: number): number | null {
  const proof = refundProof.safeParse(transactions)
  if (!proof.success) return null
  const ids = new Set<string>()
  let sum = 0
  for (const refund of proof.data.refunds) {
    if (refund.transaction_id !== proof.data.payments[0].id || ids.has(refund.id)) return null
    ids.add(refund.id)
    const [whole, fraction = ''] = refund.amount.split('.')
    const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
    if (cents <= 0) return null
    sum += cents
  }
  return sum < total ? sum : null
}

const byId = status.extend({ transactions: z.unknown().optional() })
// NC-12 ainda exige confirmar a conta recebedora e a data de aprovação.
/** Conta que recebeu a ordem. */
const receiverAccount: (order: Order) => string | null = () => null
/** Data de aprovação do pagamento. */
const approvalDate: (order: Order) => string | null = () => null

type Order = z.infer<typeof status>

/** O que a ordem informa. `detail` separa contestação em andamento da concluída. */
export type OrderFacts = {
  state: ChargeState; detail?: string; orderId: string; reference: string; cents: number
  refunded: number | null; account: string | null; approvedAt: string | null
}

const contested = (state: ChargeState) => state === 'disputed' || state === 'dispute_closed'

const facts = (order: Order, kind: ChargeKind): OrderFacts => ({
  state: chargeState(order.status, order.status_detail, kind), detail: order.status_detail, orderId: order.id,
  reference: order.external_reference, cents: Math.round(Number(order.total_amount) * 100),
  refunded: null, account: receiverAccount(order), approvedAt: approvalDate(order),
})

/**
 * Situação da ordem, só se for da nossa cobrança e no valor certo. A contestação volta mesmo divergente: quem
 * confere é o banco, e a divergência não é falha de consulta.
 * O meio vem da cobrança registrada no banco.
 */
export async function orderState(accessToken: string, charge: { id: string; orderId: string; cents: number; kind: ChargeKind }): Promise<OrderFacts> {
  const found = await call(`/v1/orders/${encodeURIComponent(charge.orderId)}`, byId, { headers: { Authorization: `Bearer ${accessToken}` } }, 5_000)
  const order = facts(found, charge.kind)
  if (found.id !== charge.orderId || (!contested(order.state)
    && (found.external_reference !== charge.id || Number(found.total_amount) !== charge.cents / 100))) {
    throw new Error('Mercado Pago: a cobrança consultada não confere')
  }
  if (order.state === 'partially_refunded') order.refunded = refundedCents(found.transactions, charge.cents)
  return order
}

const DAY = 86_400_000
const pageNumber = z.union([z.number(), z.string().regex(/^\d+$/)]).transform(Number).pipe(z.number().int().nonnegative())
const found = z.object({
  paging: z.object({ total: pageNumber, total_pages: pageNumber, offset: pageNumber, limit: pageNumber }),
  data: z.array(status.extend({
    id: z.string().min(1),
    transactions: z.object({ payments: z.array(z.object({ payment_method: z.object({ qr_code: z.string().min(1).optional() }).optional() })) }).optional(),
  })),
})

/**
 * Procura a ordem de uma cobrança que ficou sem número, pela referência externa. Só volta o que confere em referência e valor,
 * e, com `stray`, a contestação de mesma referência e outro valor, que só serve para marcar.
 * Lista vazia não prova que não houve cobrança. O período aceito é de até 30 dias e cobre a criação, com um dia de folga.
 */
export async function searchOrders(accessToken: string, charge: { id: string; cents: number; kind: ChargeKind; createdAt: Date }) {
  const begin = charge.createdAt.getTime() - DAY
  const query = new URLSearchParams({
    external_reference: charge.id,
    begin_date: new Date(begin).toISOString(),
    end_date: new Date(Math.min(Date.now() + DAY, begin + 30 * DAY)).toISOString(),
  })
  // Só conciliar depois de conferir todas as páginas, dentro do prazo da consulta original.
  const deadline = Date.now() + 5_000
  const data: z.infer<typeof found>['data'] = []
  const ids = new Set<string>()
  const incomplete = () => new Error('Mercado Pago: busca de ordens incompleta')
  let total: number | undefined
  let limit: number | undefined
  for (let page = 1; ; page++) {
    const remaining = deadline - Date.now()
    if (remaining <= 0 || page > 10) throw incomplete()
    query.set('page', String(page))
    query.set('page_size', '100')
    const result = await call(`/v1/orders?${query}`, found, { headers: { Authorization: `Bearer ${accessToken}` } }, remaining)
    const { paging } = result
    total ??= paging.total
    limit ??= paging.limit
    if (!limit || limit > 100 || paging.limit !== limit || paging.total !== total || paging.offset !== data.length
      || (paging.total_pages !== Math.ceil(total / limit) && !(total === 0 && paging.total_pages === 1))
      || result.data.length !== Math.min(limit, total - data.length)) throw incomplete()
    for (const order of result.data) {
      if (ids.has(order.id)) throw incomplete()
      ids.add(order.id)
      data.push(order)
    }
    if (data.length === total) break
  }
  return data.filter((o) => o.external_reference === charge.id).map((o) => ({
    ...facts(o, charge.kind), stray: Number(o.total_amount) !== charge.cents / 100, code: o.transactions?.payments[0]?.payment_method?.qr_code ?? null,
  })).filter((o) => !o.stray || contested(o.state))
}

const cancelled = (orderId: string) => z.object({ id: z.literal(orderId), status: z.string(), status_detail: z.string().optional() })

/**
 * Pede o cancelamento de um Pix ainda não pago. A chave é da tentativa, diferente da chave da criação.
 * Só o estado devolvido prova alguma coisa; quem decide se libera o valor é quem chamou.
 */
export async function cancelOrder(accessToken: string, orderId: string, key: string) {
  const made = await call(`/v1/orders/${encodeURIComponent(orderId)}/cancel`, cancelled(orderId), {
    method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'X-Idempotency-Key': key },
  })
  return chargeState(made.status, made.status_detail, 'pix')
}

export type RefundOrder = {
  id: string; orderId: string; cents: number; previous: number; amount: number; kind: ChargeKind
}

/** Nunca envia se a conta, a referência, a transação ou o saldo mudaram desde a solicitação. */
export function refundBody(raw: unknown, charge: RefundOrder) {
  const parsed = status.extend({
    transactions: z.object({
      payments: z.array(z.object({
        id: z.string().trim().min(1), status: z.literal('processed'), amount: z.coerce.string(),
      })).length(1),
      refunds: z.array(z.unknown()).nullish(),
    }),
  }).safeParse(raw)
  if (!parsed.success) return null
  const o = parsed.data
  const payment = o.transactions.payments[0]
  const prior = o.transactions.refunds?.length ? refundedCents(o.transactions, charge.cents) : 0
  if (o.id !== charge.orderId || o.external_reference !== charge.id || Number(o.total_amount) !== charge.cents / 100
    || Number(payment.amount) !== charge.cents / 100 || o.status !== 'processed'
    || o.status_detail !== (charge.previous ? 'partially_refunded' : 'accredited')
    || prior !== charge.previous || !Number.isSafeInteger(charge.amount) || charge.amount < 1
    || charge.amount > charge.cents - charge.previous) return null
  return charge.amount === charge.cents ? {} : { transactions: [{ id: payment.id, amount: amount(charge.amount) }] }
}

export async function sendRefund(token: string, charge: RefundOrder, key: string): Promise<'failed' | 'check'> {
  const path = '/v1/orders/' + encodeURIComponent(charge.orderId)
  const headers = { Authorization: 'Bearer ' + token }
  const found = await call(path, z.unknown(), { headers }, 5_000)
  const body = refundBody(found, charge)
  if (!body) return 'failed'
  try {
    await call(path + '/refund', z.unknown(), {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'X-Idempotency-Key': key },
      body: JSON.stringify(body),
    })
  } catch (error) {
    if (error instanceof MercadoPagoError && [400, 401, 403, 404, 422].includes(error.status)) return 'failed'
    // Resposta perdida ou ambígua. Só o GET pode confirmar o dinheiro devolvido.
  }
  return 'check'
}
