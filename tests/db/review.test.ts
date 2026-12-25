import { describe, expect, it, vi } from 'vitest'
import { auth } from '@/auth/server'
import { signInWithUsername } from '@/auth/sign-in'
import { DEFAULT_PASSWORD, newUser, root, uniqueName } from './helpers'

describe('achados da revisão da troca para o Better Auth', () => {
  it('uma conexão ociosa que cai não derruba o processo', () => {
    const pool = auth().options.database as import('pg').Pool
    expect(pool.listenerCount('error')).toBeGreaterThan(0)
  })
  it('login que cruza com a redefinição de senha não deixa sessão aberta', async () => {
    const name = uniqueName()
    const id = await newUser(name)
    const ctx = await auth().$context
    // A primeira conferência passa com o hash antigo; na segunda a senha já foi trocada.
    const verify = vi.spyOn(ctx.password, 'verify').mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect(await signInWithUsername(name, DEFAULT_PASSWORD)).toBe('invalid')
    verify.mockRestore()
    expect(await root`select 1 from auth.session where "userId" = ${id}`).toHaveLength(0)
  })
})
