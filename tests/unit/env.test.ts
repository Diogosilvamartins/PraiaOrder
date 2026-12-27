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
  it('o segredo do agendador é opcional e, se definido, tem 16 caracteres ou mais', () => {
    expect(parseEnv(ok).CRON_SECRET).toBeUndefined()
    expect(parseEnv({ ...ok, CRON_SECRET: 'a'.repeat(16) }).CRON_SECRET).toBe('a'.repeat(16))
    expect(() => parseEnv({ ...ok, CRON_SECRET: 'a'.repeat(15) })).toThrow(/CRON_SECRET/)
  })
  it('a frequência de outro agendador é opcional, em minutos inteiros', () => {
    expect(parseEnv(ok).RECONCILE_EVERY_MINUTES).toBeUndefined()
    expect(parseEnv({ ...ok, RECONCILE_EVERY_MINUTES: '5' }).RECONCILE_EVERY_MINUTES).toBe(5)
    for (const bad of ['0', '1.5', 'cinco']) expect(() => parseEnv({ ...ok, RECONCILE_EVERY_MINUTES: bad })).toThrow(/RECONCILE_EVERY_MINUTES/)
  })
  it('aceita a configuração completa', () => {
    expect(() => parseEnv(ok)).not.toThrow()
  })
})
