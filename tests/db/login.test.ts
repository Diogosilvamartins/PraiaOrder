import { describe, expect, it, vi } from 'vitest'
import { attemptLogin } from '@/features/auth/login'
import { uniqueName } from './helpers'

describe('bloqueio de login', () => {
  it('depois de 5 erros, nem a senha certa é testada por 15 minutos', async () => {
    const name = uniqueName()
    const signIn = vi.fn(async (): Promise<'ok' | 'invalid'> => 'invalid')
    for (let i = 0; i < 5; i++) expect(await attemptLogin(name, 'senha-errada-123', signIn)).toBe('invalid')
    signIn.mockResolvedValue('ok')
    expect(await attemptLogin(name, 'senha-certa-1234', signIn)).toBe('locked')
    expect(signIn).toHaveBeenCalledTimes(5)
  })
  it('tentativas simultâneas não passam do limite', async () => {
    const name = uniqueName()
    const signIn = vi.fn(async () => 'invalid' as const)
    const results = await Promise.all(Array.from({ length: 20 }, () => attemptLogin(name, 'x'.repeat(12), signIn)))
    expect(results.filter((r) => r === 'invalid')).toHaveLength(5)
  })
  it('acertar zera a contagem', async () => {
    const name = uniqueName()
    for (let i = 0; i < 4; i++) await attemptLogin(name, 'x'.repeat(12), async () => 'invalid')
    expect(await attemptLogin(name, 'x'.repeat(12), async () => 'ok')).toBe('ok')
    expect(await attemptLogin(name, 'x'.repeat(12), async () => 'invalid')).toBe('invalid')
  })
  it('usuário mal formado é recusado sem consultar o Auth', async () => {
    const signIn = vi.fn(async () => 'ok' as const)
    expect(await attemptLogin('a b', 'x'.repeat(12), signIn)).toBe('invalid')
    expect(signIn).not.toHaveBeenCalled()
  })
})
