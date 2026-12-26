import 'server-only'
import { z } from 'zod'
import { env } from '@/env'

/** `refused`: o Mercado Pago processou e recusou (402). Tentar de novo igual não costuma resolver. */
export class MercadoPagoError extends Error {
  constructor(path: string, status: number, reason: string) {
    super(`Mercado Pago ${path}: http ${status}${reason && ` (${reason})`}`)
    this.refused = status === 402
  }
  readonly refused: boolean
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
async function call(path: string, init: RequestInit, ms = 8_000): Promise<unknown> {
  const response = await fetch(`${env().MP_API_URL}${path}`, { ...init, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(ms) })
  if (!response.ok) throw new MercadoPagoError(path.split('/').slice(0, 3).join('/'), response.status, await reasonOf(response))
  return response.json()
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

const token = async (grant: Record<string, string>) => tokens.parse(await call('/oauth/token', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ client_id: env().MP_CLIENT_ID, client_secret: env().MP_CLIENT_SECRET, ...grant }),
}))

export const exchangeCode = (code: string, verifier: string) =>
  token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri() })
export const renew = (refreshToken: string) => token({ grant_type: 'refresh_token', refresh_token: refreshToken })

const amount = (cents: number) => (cents / 100).toFixed(2)

// O Mercado Pago exige um e-mail em toda cobrança. Vai um endereço nosso, que não recebe mensagens, e o cliente não digita nada.
const payer = (chargeId: string) => ({ email: `cliente-${chargeId}@${new URL(env().APP_URL).hostname}` })

const created = z.object({
  id: z.string().min(1),
  transactions: z.object({ payments: z.array(z.object({ payment_method: z.object({ qr_code: z.string().min(1) }) })).min(1) }),
})

export async function createPixOrder(accessToken: string, charge: { id: string; cents: number }) {
  const order = created.parse(await call('/v1/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}`, 'X-Idempotency-Key': charge.id },
    body: JSON.stringify({
      type: 'online', processing_mode: 'automatic', external_reference: charge.id, total_amount: amount(charge.cents),
      payer: payer(charge.id),
      transactions: { payments: [{ amount: amount(charge.cents), payment_method: { id: 'pix', type: 'bank_transfer' }, expiration_time: 'PT30M' }] },
    }),
  }))
  return { orderId: order.id, code: order.transactions.payments[0].payment_method.qr_code }
}

/** O cartão já cifrado pelo formulário do Mercado Pago na tela do cliente: o número nunca passa por aqui. */
export type CardData = { token: string; method: string; type: 'credit_card' | 'debit_card'; document?: { type: string; number: string } }

const charged = z.object({ id: z.string().min(1), status: z.string(), status_detail: z.string().optional() })

/** À vista. `paid` e `review` têm pedido no Mercado Pago; `refused` não cobrou nada. */
export async function createCardOrder(accessToken: string, charge: { id: string; cents: number }, card: CardData) {
  const order = charged.parse(await call('/v1/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}`, 'X-Idempotency-Key': charge.id },
    body: JSON.stringify({
      type: 'online', processing_mode: 'automatic', external_reference: charge.id, total_amount: amount(charge.cents),
      payer: { ...payer(charge.id), ...(card.document && { identification: card.document }) },
      transactions: { payments: [{ amount: amount(charge.cents), payment_method: { id: card.method, type: card.type, token: card.token, installments: 1 } }] },
    }),
  }, 12_000))
  const state = order.status === 'processed' && order.status_detail === 'accredited' ? 'paid' as const
    : ['failed', 'canceled', 'action_required'].includes(order.status) ? 'refused' as const : 'review' as const
  return { orderId: order.id, state }
}

const status = z.object({
  id: z.string(), status: z.string(), status_detail: z.string().optional(),
  external_reference: z.string(), total_amount: z.coerce.string(),
})

/** 'paid' só com o crédito confirmado, da nossa cobrança e no valor certo. */
export async function orderState(accessToken: string, charge: { id: string; orderId: string; cents: number }): Promise<'paid' | 'ended' | 'failed' | 'open'> {
  const order = status.parse(await call(`/v1/orders/${encodeURIComponent(charge.orderId)}`, { headers: { Authorization: `Bearer ${accessToken}` } }, 5_000))
  if (order.id !== charge.orderId || order.external_reference !== charge.id || Number(order.total_amount) !== charge.cents / 100) {
    throw new Error('Mercado Pago: a cobrança consultada não confere')
  }
  if (order.status === 'processed' && order.status_detail === 'accredited') return 'paid'
  if (order.status === 'failed') return 'failed'
  return ['canceled', 'expired', 'refunded'].includes(order.status) ? 'ended' : 'open'
}
