import { sql } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { changeStaffRole, createStaff, createEstablishmentWithOwner, removeStaff, resetStaffPassword } from '@/features/team/accounts'
import { auth } from '@/auth/server'
import { addMember, asUser, canLogin, member, newEstablishment, platformAdmin, root, uniqueName } from './helpers'

const PASS = 'senha-inicial-123'
let a: string, b: string, ownerA: string, ownerB: string

beforeAll(async () => {
  a = await newEstablishment('A'); b = await newEstablishment('B')
  ownerA = await member(a, 'owner'); ownerB = await member(b, 'owner')
})

async function staff(username = uniqueName(), role = 'waiter') {
  const r = await createStaff({ actorId: ownerA, establishmentId: a, username, password: PASS, role })
  if (!r.ok) throw new Error(r.error)
  return r.userId
}

const exists = async (id: string) => (await root`select 1 from auth."user" where id = ${id}`).length === 1

describe('contas da equipe', () => {
  it('o dono cria um funcionário que entra com usuário e senha', async () => {
    const username = uniqueName()
    const id = await staff(username)
    expect(await canLogin(username, PASS)).toBe(true)
    expect(await asUser(ownerA, sql`select username from public.profiles where user_id = ${id}`)).toEqual([{ username }])
  })
  it('ninguém se cadastra sozinho', async () => {
    const username = uniqueName()
    await expect(auth().api.signUpEmail({ body: { email: `${username}@x.test`, name: username, password: PASS } })).rejects.toThrow()
    expect(await root`select 1 from auth."user" where email = ${`${username}@x.test`}`).toHaveLength(0)
  })
  it('garçom não cria logins, e nenhuma conta sobra', async () => {
    const actor = await member(a, 'waiter')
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
  it('o gerente cria, troca a senha e a função, e remove quem está abaixo dele; mais ninguém', async () => {
    const manager = { actorId: await member(a, 'manager'), establishmentId: a }
    const username = uniqueName()
    const created = await createStaff({ ...manager, username, password: PASS, role: 'waiter' })
    if (!created.ok) throw new Error(created.error)
    const target = { ...manager, userId: created.userId }
    expect(await resetStaffPassword({ ...target, password: 'outra-senha-456' })).toEqual({ ok: true })
    expect(await changeStaffRole({ ...target, role: 'cashier' })).toEqual({ ok: true })
    const no = { ok: false, error: 'forbidden' }
    expect(await changeStaffRole({ ...target, role: 'manager' })).toEqual(no)
    expect(await createStaff({ ...manager, username: uniqueName(), password: PASS, role: 'manager' })).toEqual(no)
    for (const userId of [ownerA, await member(a, 'manager'), await member(b, 'waiter')]) {
      expect(await resetStaffPassword({ ...manager, userId, password: 'invasao-12345' })).toEqual(no)
      expect(await changeStaffRole({ ...manager, userId, role: 'bar' })).toEqual(no)
      expect(await removeStaff({ ...manager, userId })).toEqual(no)
    }
    expect(await removeStaff(target)).toEqual({ ok: true })
    expect(await exists(created.userId)).toBe(false)
  })
  it('caixa não remove, e o dono não é removido pela tela', async () => {
    const caixa = await member(a, 'cashier')
    const id = await staff()
    expect(await removeStaff({ actorId: caixa, establishmentId: a, userId: id })).toEqual({ ok: false, error: 'forbidden' })
    expect(await exists(id)).toBe(true)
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
