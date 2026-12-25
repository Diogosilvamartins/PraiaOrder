import { createClient } from '@supabase/supabase-js'
import { sql } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { usernameToEmail } from '@/auth/username'
import { attemptLogin } from '@/features/auth/login'
import { changeOwnPassword } from '@/features/auth/change-password'
import { createStaff, resetStaffPassword } from '@/features/team/accounts'
import { affected, asUser, errorCode, member, newEstablishment, newUser, root, uniqueName } from './helpers'

const anon = () => createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } })

describe('I1: limite de login', () => {
  it('falha do Auth não conta como senha errada', async () => {
    const name = uniqueName()
    for (let i = 0; i < 8; i++) expect(await attemptLogin(name, 'x'.repeat(12), async () => 'unavailable')).toBe('unavailable')
    expect(await attemptLogin(name, 'x'.repeat(12), async () => 'ok')).toBe('ok')
  })
  it('um mesmo IP é bloqueado mesmo trocando de usuário', async () => {
    const ip = `ip-${uniqueName()}`
    for (let i = 0; i < 30; i++) await attemptLogin(uniqueName(), 'x'.repeat(12), async () => 'invalid', ip)
    const signIn = vi.fn(async () => 'ok' as const)
    expect(await attemptLogin(uniqueName(), 'x'.repeat(12), signIn, ip)).toBe('locked')
    expect(signIn).not.toHaveBeenCalled()
  })
  it('logins certos não gastam o limite do IP', async () => {
    const ip = `ip-${uniqueName()}`
    for (let i = 0; i < 40; i++) expect(await attemptLogin(uniqueName(), 'x'.repeat(12), async () => 'ok', ip)).toBe('ok')
  })
})

describe('I2: um dono não mexe em outro dono', () => {
  it('nem rebaixa, remove ou promove, mesmo direto no banco', async () => {
    const est = await newEstablishment()
    const owner = await member(est, 'owner')
    const partner = await member(est, 'owner')
    const waiter = await member(est, 'waiter')
    expect(await affected(owner, sql`update public.memberships set role = 'waiter' where user_id = ${partner}`)).toBe(0)
    expect(await affected(owner, sql`delete from public.memberships where user_id = ${partner}`)).toBe(0)
    expect(await errorCode(asUser(owner, sql`update public.memberships set role = 'owner' where user_id = ${waiter}`))).toBe('42501')
  })
})

describe('I3: ninguém anexa a conta de outra pessoa', () => {
  it('recusa conta que já trabalha em outro lugar', async () => {
    const a = await newEstablishment(), b = await newEstablishment()
    const ownerA = await member(a, 'owner')
    const waiterB = await member(b, 'waiter')
    expect(await errorCode(asUser(ownerA, sql`insert into public.memberships (establishment_id, user_id, role) values (${a}, ${waiterB}, 'waiter')`))).toBe('42501')
    expect(await errorCode(asUser(ownerA, sql`select public.add_staff(${a}, ${waiterB}, 'waiter')`))).toBe('42501')
  })
})

describe('I4: sessão expira', () => {
  it('depois de 24 horas não renova mais', async () => {
    const name = uniqueName()
    const id = await newUser(name)
    const client = anon()
    const { data } = await client.auth.signInWithPassword({ email: usernameToEmail(name), password: 'senha-de-teste-123' })
    await root`update auth.sessions set created_at = now() - interval '25 hours' where user_id = ${id}`
    const refreshed = await client.auth.refreshSession({ refresh_token: data.session!.refresh_token })
    expect(refreshed.error).not.toBeNull()
  })
})

describe('I5: senhas', () => {
  it('recusa senha comum ou com o nome de usuário', async () => {
    const est = await newEstablishment()
    const owner = await member(est, 'owner')
    const username = uniqueName()
    const base = { actorId: owner, establishmentId: est, username, role: 'waiter' }
    expect(await createStaff({ ...base, password: '1234567890' })).toEqual({ ok: false, error: 'invalid' })
    expect(await createStaff({ ...base, password: `${username}-99` })).toEqual({ ok: false, error: 'invalid' })
    const created = await createStaff({ ...base, password: 'mare-alta-no-verao' })
    if (!created.ok) throw new Error(created.error)
    expect(await resetStaffPassword({ actorId: owner, establishmentId: est, userId: created.userId, password: `x-${username}` })).toEqual({ ok: false, error: 'invalid' })
  })
  it('cada pessoa troca a própria senha informando a atual', async () => {
    const name = uniqueName()
    const id = await newUser(name)
    const client = anon()
    await client.auth.signInWithPassword({ email: usernameToEmail(name), password: 'senha-de-teste-123' })
    const deps = {
      verify: async (email: string, password: string) => ((await anon().auth.signInWithPassword({ email, password })).error ? 'invalid' as const : 'ok' as const),
      update: async (password: string) => !(await client.auth.updateUser({ password })).error,
    }
    expect(await changeOwnPassword({ userId: id, current: 'errada-errada', next: 'vento-sul-forte-1' }, deps)).toBe('wrong_current')
    expect(await changeOwnPassword({ userId: id, current: 'senha-de-teste-123', next: '1234567890' }, deps)).toBe('invalid')
    expect(await changeOwnPassword({ userId: id, current: 'senha-de-teste-123', next: 'vento-sul-forte-1' }, deps)).toBe('ok')
    expect((await anon().auth.signInWithPassword({ email: usernameToEmail(name), password: 'vento-sul-forte-1' })).error).toBeNull()
  })
})
