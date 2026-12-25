import { sql } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { addMember, affected, asUser, errorCode, member, newEstablishment, newUser, root } from './helpers'

let a: string, b: string, ownerA: string, ownerB: string
const DENIED = '42501'

beforeAll(async () => {
  a = await newEstablishment('A'); b = await newEstablishment('B')
  ownerA = await member(a, 'owner'); ownerB = await member(b, 'owner')
})

describe('isolamento entre estabelecimentos', () => {
  it('o dono de A não lê nada de B', async () => {
    expect(await asUser(ownerA, sql`select * from public.establishments where id = ${b}`)).toEqual([])
    expect(await asUser(ownerA, sql`select * from public.memberships where establishment_id = ${b}`)).toEqual([])
    expect(await asUser(ownerA, sql`select * from public.audit_log where establishment_id = ${b}`)).toEqual([])
    expect(await asUser(ownerA, sql`select * from public.profiles where user_id = ${ownerB}`)).toEqual([])
  })
  it('o dono de A não altera nem apaga em B', async () => {
    expect(await affected(ownerA, sql`update public.establishments set name = 'x' where id = ${b}`)).toBe(0)
    expect(await affected(ownerA, sql`update public.memberships set role = 'bar' where establishment_id = ${b}`)).toBe(0)
    expect(await affected(ownerA, sql`delete from public.memberships where establishment_id = ${b}`)).toBe(0)
  })
  it('o dono de A não insere em B', async () => {
    const intruso = await newUser()
    expect(await errorCode(asUser(ownerA, sql`insert into public.memberships (establishment_id, user_id, role) values (${b}, ${intruso}, 'waiter')`))).toBe(DENIED)
  })
  it('gerente em A e garçom em B não gerencia B', async () => {
    const duplo = await member(a, 'manager')
    await addMember(b, duplo, 'waiter')
    expect((await asUser(duplo, sql`select * from public.memberships where establishment_id = ${b}`)).length).toBe(1)
    expect(await asUser(duplo, sql`select * from public.audit_log where establishment_id = ${b}`)).toEqual([])
  })
  it('vínculo apagado corta o acesso na consulta seguinte', async () => {
    const ex = await member(a, 'waiter')
    expect((await asUser(ex, sql`select * from public.establishments`)).length).toBe(1)
    await root`delete from public.memberships where user_id = ${ex}`
    expect(await asUser(ex, sql`select * from public.establishments`)).toEqual([])
  })
})
