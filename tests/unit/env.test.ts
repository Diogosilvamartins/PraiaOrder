import { describe, expect, it } from 'vitest'
import { parseEnv } from '@/env'

const ok = {
  DATABASE_URL: 'postgresql://a:b@localhost/x', AUTH_DATABASE_URL: 'postgresql://c:d@localhost/x',
  BETTER_AUTH_SECRET: 'x'.repeat(32), APP_URL: 'https://y.co',
}

describe('parseEnv', () => {
  it('lista os nomes ausentes', () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL.*AUTH_DATABASE_URL.*BETTER_AUTH_SECRET.*APP_URL/)
  })
  it('não revela valores na mensagem de erro', () => {
    let message = ''
    try { parseEnv({ ...ok, DATABASE_URL: 'segredo-nao-url', BETTER_AUTH_SECRET: 'chave-curta' }) } catch (e) { message = String(e) }
    expect(message).toContain('DATABASE_URL')
    expect(message).not.toContain('segredo')
    expect(message).not.toContain('chave-curta')
  })
  it('banco fora da máquina exige o certificado conferido', () => {
    const remote = 'postgresql://a:b@db.example.com/x'
    expect(() => parseEnv({ ...ok, DATABASE_URL: `${remote}?sslmode=require` })).toThrow(/DATABASE_URL/)
    expect(() => parseEnv({ ...ok, AUTH_DATABASE_URL: remote })).toThrow(/AUTH_DATABASE_URL/)
    expect(() => parseEnv({ ...ok, DATABASE_URL: `${remote}?sslmode=verify-full` })).not.toThrow()
  })
  it('as chaves do Mercado Pago só podem ir para o próprio Mercado Pago ou para a máquina local', () => {
    expect(parseEnv(ok).MP_API_URL).toBe('https://api.mercadopago.com')
    expect(() => parseEnv({ ...ok, MP_API_URL: 'https://api.mercadopago.com.example.com' })).toThrow(/MP_API_URL/)
  })
  it('aceita a configuração completa', () => {
    expect(() => parseEnv(ok)).not.toThrow()
  })
})
