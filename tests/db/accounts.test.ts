import { createClient } from '@supabase/supabase-js'
import { sql } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { createStaff, createEstablishmentWithOwner, removeStaff, resetStaffPassword } from '@/features/team/accounts'
import { usernameToEmail } from '@/auth/username'
import { addMember, asUser, member, newEstablishment, platformAdmin, root, uniqueName } from './helpers'

const PASS = 'senha-inicial-123'
let a: string, b: string, ownerA: string, ownerB: string

beforeAll(async () => {
  a = await newEstablishment('A'); b = await newEstablishment('B')
  ownerA = await member(a, 'owner'); ownerB = await member(b, 'owner')
})

async function canLogin(username: string, password: string) {
  const c = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
  return !(await c.auth.signInWithPassword({ email: usernameToEmail(username), password })).error
}

async function staff(username = uniqueName(), role = 'waiter') {
  const r = await createStaff({ actorId: ownerA, establishmentId: a, username, password: PASS, role })
  if (!r.ok) throw new Error(r.error)
  return r.userId
}

const exists = async (id: string) => (await root`select 1 from auth.users where id = ${id}`).length === 1

describe('contas da equipe', () => {
  it('o dono cria um funcionário que entra com usuário e senha', async () => {
    const username = uniqueName()
    const id = await staff(username)
    expect(await canLogin(username, PASS)).toBe(true)
    expect(await asUser(ownerA, sql`select username from public.profiles where user_id = ${id}`)).toEqual([{ username }])
  })
  it('ninguém se cadastra sozinho', async () => {
    const c = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
    const { error } = await c.auth.signUp({ email: usernameToEmail(uniqueName()), password: PASS })
    expect(error).not.toBeNull()
  })
  it.each(['manager', 'waiter'] as const)('%s não cria logins, e nenhuma conta sobra', async (role) => {
    const actor = await member(a, role)
    const username = uniqueName()
    expect(await createStaff({ actorId: actor, establishmentId: a, username, password: PASS, role: 'bar' })).toEqual({ ok: false, error: 'forbidden' })
    expect(await canLogin(username, PASS)).toBe(false)
  })
  it('o dono de A não cria em B nem cria outro dono', async () => {
    const base = { actorId: ownerA, username: uniqueName(), password: PASS }
    expect(await createStaff({ ...base, establishmentId: b, role: 'waiter' })).toEqual({ ok: false, error: 'forbidden' })
    expect(await createStaff({ ...base, establishmentId: a, role: 'owner' })).toEqual({ ok: false, error: 'forbidden' })
  })
  it('recusa nome em uso e entrada inválida', async () => {
    const username = uniqueName()
    await staff(username)
    const base = { actorId: ownerA, establishmentId: a, role: 'waiter', password: PASS }
    expect(await createStaff({ ...base, username })).toEqual({ ok: false, error: 'taken' })
    expect(await createStaff({ ...base, username: 'x y' })).toEqual({ ok: false, error: 'invalid' })
    expect(await createStaff({ ...base, username: uniqueName(), password: 'curta' })).toEqual({ ok: false, error: 'invalid' })
  })
  it('o dono redefine a senha de um funcionário', async () => {
    const username = uniqueName()
    const id = await staff(username)
    expect(await resetStaffPassword({ actorId: ownerA, establishmentId: a, userId: id, password: 'outra-senha-456' })).toEqual({ ok: true })
    expect(await canLogin(username, PASS)).toBe(false)
    expect(await canLogin(username, 'outra-senha-456')).toBe(true)
  })
  it('o dono não redefine senha de outro dono nem de quem também trabalha em outro lugar', async () => {
    const socio = await member(a, 'owner')
    const duplo = await member(a, 'waiter')
    await addMember(b, duplo, 'waiter')
    for (const userId of [socio, duplo, ownerB]) {
      expect(await resetStaffPassword({ actorId: ownerA, establishmentId: a, userId, password: 'invasao-12345' })).toEqual({ ok: false, error: 'forbidden' })
    }
  })
  it('remover apaga a conta de quem não tem outro vínculo', async () => {
    const id = await staff()
    expect(await removeStaff({ actorId: ownerA, establishmentId: a, userId: id })).toEqual({ ok: true })
    expect(await exists(id)).toBe(false)
  })
  it('remover quem trabalha em dois lugares mantém a conta', async () => {
    const duplo = await member(a, 'waiter')
    await addMember(b, duplo, 'bar')
    expect(await removeStaff({ actorId: ownerA, establishmentId: a, userId: duplo })).toEqual({ ok: true })
    expect(await exists(duplo)).toBe(true)
  })
  it('gerente não remove, e o dono não é removido pela tela', async () => {
    const gerente = await member(a, 'manager')
    const id = await staff()
    expect(await removeStaff({ actorId: gerente, establishmentId: a, userId: id })).toEqual({ ok: false, error: 'forbidden' })
    expect(await removeStaff({ actorId: ownerA, establishmentId: a, userId: ownerA })).toEqual({ ok: false, error: 'forbidden' })
  })
})

describe('admin da plataforma', () => {
  it('cria o estabelecimento com o login do dono', async () => {
    const boss = await platformAdmin()
    const username = uniqueName()
    const r = await createEstablishmentWithOwner({ actorId: boss, name: 'Nova', username, password: PASS })
    expect(r.ok).toBe(true)
    expect(await canLogin(username, PASS)).toBe(true)
  })
  it('quem não é admin não cria, e nenhuma conta sobra', async () => {
    const username = uniqueName()
    expect(await createEstablishmentWithOwner({ actorId: ownerA, name: 'Nova', username, password: PASS })).toEqual({ ok: false, error: 'forbidden' })
    expect(await canLogin(username, PASS)).toBe(false)
  })
})
