import { describe, expect, it } from 'vitest'
import { parseEnv } from '@/env'

describe('parseEnv', () => {
  it('lista os nomes ausentes', () => {
    expect(() => parseEnv({})).toThrow(/SUPABASE_URL.*SUPABASE_ANON_KEY.*SUPABASE_SERVICE_ROLE_KEY.*DATABASE_URL.*APP_URL/)
  })
  it('não revela valores na mensagem de erro', () => {
    let message = ''
    try { parseEnv({ SUPABASE_URL: 'segredo-nao-url', SUPABASE_SERVICE_ROLE_KEY: 'chave-secreta' }) } catch (e) { message = String(e) }
    expect(message).not.toContain('segredo')
    expect(message).not.toContain('chave-secreta')
  })
})
