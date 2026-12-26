import { describe, expect, it } from 'vitest'
import { buildCsp, STATIC_HEADERS } from '@/security-headers'

describe('cabeçalhos de segurança', () => {
  it('envia os cabeçalhos fixos', () => {
    const h = Object.fromEntries(STATIC_HEADERS.map((x) => [x.key, x.value]))
    expect(h['Strict-Transport-Security']).toMatch(/max-age=\d{7,}/)
    expect(h['X-Content-Type-Options']).toBe('nosniff')
    expect(h['Referrer-Policy']).toBe('strict-origin-when-cross-origin')
  })
  it('localização só na própria página; câmera e microfone nunca', () => {
    const h = Object.fromEntries(STATIC_HEADERS.map((x) => [x.key, x.value]))
    expect(h['Permissions-Policy']).toBe('camera=(), microphone=(), geolocation=(self)')
  })
  it('imagem de fora, só a do mapa', () => {
    expect(buildCsp('abc', false)).toContain("img-src 'self' data: https://tile.openstreetmap.org;")
  })
  it('a CSP proíbe moldura e só aceita script com nonce', () => {
    const csp = buildCsp('abc', false)
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic'")
    expect(csp).not.toContain('unsafe-eval')
  })
  it('só as telas em que o cliente paga abrem para o formulário de cartão do Mercado Pago', () => {
    expect(buildCsp('abc', false)).not.toContain('mercadopago')
    expect(buildCsp('abc', false, true)).toContain("frame-src 'self' https://*.mercadopago.com")
  })
})
