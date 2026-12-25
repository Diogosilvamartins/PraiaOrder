import 'server-only'
import { z } from 'zod'
import { env } from '@/env'

/** Só este arquivo fala com o Mercado Pago. Erros levam o código HTTP, nunca a resposta nem as chaves. */
async function call(path: string, init: RequestInit, ms = 8_000): Promise<unknown> {
  const response = await fetch(`${env().MP_API_URL}${path}`, { ...init, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(ms) })
  if (!response.ok) throw new Error(`Mercado Pago ${path.split('/').slice(0, 3).join('/')}: http ${response.status}`)
  return response.json()
}

export const pixEnabled = () => !!env().MP_CLIENT_ID && !!env().MP_CLIENT_SECRET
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

const created = z.object({
  id: z.string().min(1),
  transactions: z.object({ payments: z.array(z.object({ payment_method: z.object({ qr_code: z.string().min(1) }) })).min(1) }),
})

export async function createPixOrder(accessToken: string, charge: { id: string; cents: number; email: string }) {
  const order = created.parse(await call('/v1/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}`, 'X-Idempotency-Key': charge.id },
    body: JSON.stringify({
      type: 'online', processing_mode: 'automatic', external_reference: charge.id, total_amount: amount(charge.cents),
      payer: { email: charge.email },
      transactions: { payments: [{ amount: amount(charge.cents), payment_method: { id: 'pix', type: 'bank_transfer' }, expiration_time: 'PT30M' }] },
    }),
  }))
  return { orderId: order.id, code: order.transactions.payments[0].payment_method.qr_code }
}

const status = z.object({
  id: z.string(), status: z.string(), status_detail: z.string().optional(),
  external_reference: z.string(), total_amount: z.coerce.string(),
})

/** 'paid' só com o crédito confirmado, da nossa cobrança e no valor certo. */
export async function orderState(accessToken: string, charge: { id: string; orderId: string; cents: number }): Promise<'paid' | 'ended' | 'open'> {
  const order = status.parse(await call(`/v1/orders/${encodeURIComponent(charge.orderId)}`, { headers: { Authorization: `Bearer ${accessToken}` } }, 5_000))
  if (order.id !== charge.orderId || order.external_reference !== charge.id || Number(order.total_amount) !== charge.cents / 100) {
    throw new Error('Mercado Pago: a cobrança consultada não confere')
  }
  if (order.status === 'processed' && order.status_detail === 'accredited') return 'paid'
  return ['canceled', 'failed', 'expired', 'refunded'].includes(order.status) ? 'ended' : 'open'
}
