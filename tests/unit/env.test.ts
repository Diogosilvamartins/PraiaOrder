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
  it('aceita a configuração completa', () => {
    expect(() => parseEnv(ok)).not.toThrow()
  })
})
