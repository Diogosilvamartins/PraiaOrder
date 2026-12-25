import { sql } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { passwordMatches, setPassword } from '@/auth/admin'
import { auth } from '@/auth/server'
import { sessionUser } from '@/auth/session-check'
import { attemptLogin } from '@/features/auth/login'
import { changeOwnPassword } from '@/features/auth/change-password'
import { createStaff, resetStaffPassword } from '@/features/team/accounts'
import { affected, asUser, canLogin, DEFAULT_PASSWORD, errorCode, member, newEstablishment, newUser, root, uniqueName } from './helpers'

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

/** Entra e devolve o cabeçalho Cookie que o navegador mandaria. */
async function signedIn(name: string) {
  const response = await auth().api.signInUsername({ body: { username: name, password: DEFAULT_PASSWORD }, asResponse: true })
  return new Headers({ cookie: response.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') })
}

describe('I4: sessão expira', () => {
  it('dura no máximo 24 horas, mesmo em uso', async () => {
    const name = uniqueName()
    const id = await newUser(name)
    const headers = await signedIn(name)
    const [s] = await root`select extract(epoch from "expiresAt" - "createdAt")::int as ttl from auth.session where "userId" = ${id}`
    expect(Math.abs(s.ttl - 86_400)).toBeLessThan(5)
    await root`update auth.session set "updatedAt" = now() - interval '1 hour' where "userId" = ${id}`
    expect(await sessionUser(headers)).toEqual({ id })
    const [after] = await root`select extract(epoch from "expiresAt" - "createdAt")::int as ttl from auth.session where "userId" = ${id}`
    expect(after.ttl).toBe(s.ttl)
    await root`update auth.session set "expiresAt" = now() - interval '1 minute' where "userId" = ${id}`
    expect(await sessionUser(headers)).toBeNull()
  })
  it('parada há mais de 8 horas é apagada', async () => {
    const name = uniqueName()
    const id = await newUser(name)
    const headers = await signedIn(name)
    await root`update auth.session set "updatedAt" = now() - interval '9 hours' where "userId" = ${id}`
    expect(await sessionUser(headers)).toBeNull()
    expect(await root`select 1 from auth.session where "userId" = ${id}`).toHaveLength(0)
  })
  it('redefinir a senha derruba as sessões abertas', async () => {
    const name = uniqueName()
    const id = await newUser(name)
    const headers = await signedIn(name)
    expect(await setPassword(id, 'outra-senha-456')).toBe(true)
    expect(await sessionUser(headers)).toBeNull()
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
  it('cada pessoa troca a própria senha informando a atual, e as outras sessões caem', async () => {
    const name = uniqueName()
    const id = await newUser(name)
    const headers = await signedIn(name)
    const other = await signedIn(name)
    const deps = {
      verify: async (_: string, password: string) => ((await passwordMatches(id, password)) ? 'ok' as const : 'invalid' as const),
      update: async (currentPassword: string, newPassword: string) =>
        !!(await auth().api.changePassword({ body: { currentPassword, newPassword, revokeOtherSessions: true }, headers })),
    }
    expect(await changeOwnPassword({ userId: id, current: 'errada-errada', next: 'vento-sul-forte-1' }, deps)).toBe('wrong_current')
    expect(await changeOwnPassword({ userId: id, current: DEFAULT_PASSWORD, next: '1234567890' }, deps)).toBe('invalid')
    expect(await changeOwnPassword({ userId: id, current: DEFAULT_PASSWORD, next: 'vento-sul-forte-1' }, deps)).toBe('ok')
    expect(await sessionUser(other)).toBeNull()
    expect(await canLogin(name, 'vento-sul-forte-1')).toBe(true)
  })
})
