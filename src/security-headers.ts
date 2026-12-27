import { TILE_ORIGIN } from './features/delivery/tiles'

export const STATIC_HEADERS = [
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self)' },
]

// O formulário de cartão do Mercado Pago: campos em quadros dele, chamadas e imagens dos domínios dele.
const MERCADO_PAGO = 'https://*.mercadopago.com https://*.mercadopago.com.br https://*.mercadolibre.com https://*.mlstatic.com https://*.mpstatic.com'

/** `payments` só nas telas em que o cliente paga. */
export function buildCsp(nonce: string, dev: boolean, payments = false): string {
  const extra = payments ? ` ${MERCADO_PAGO}` : ''
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'unsafe-inline'${extra}`,
    `img-src 'self' data: ${TILE_ORIGIN}${extra}`,
    `connect-src 'self'${extra}`,
    ...(payments ? [`frame-src 'self'${extra}`, `font-src 'self' data:${extra}`] : []),
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}
