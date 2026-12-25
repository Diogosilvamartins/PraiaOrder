import { describe, expect, it } from 'vitest'
import { parseEnv } from '@/env'

describe('parseEnv', () => {
  it('lista os nomes ausentes', () => {
    expect(() => parseEnv({})).toThrow(/SUPABASE_URL.*SUPABASE_ANON_KEY.*SUPABASE_SERVICE_ROLE_KEY.*APP_URL/)
  })
  it('não revela valores na mensagem de erro', () => {
    let message = ''
    try { parseEnv({ SUPABASE_URL: 'segredo-nao-url', SUPABASE_SERVICE_ROLE_KEY: 'chave-secreta' }) } catch (e) { message = String(e) }
    expect(message).not.toContain('segredo')
    expect(message).not.toContain('chave-secreta')
  })
  it('não exige DATABASE_URL, porque na Cloudflare a conexão vem do Hyperdrive', () => {
    expect(() => parseEnv({ SUPABASE_URL: 'https://x.co', SUPABASE_ANON_KEY: 'a', SUPABASE_SERVICE_ROLE_KEY: 'b', APP_URL: 'https://y.co' })).not.toThrow()
  })
})
