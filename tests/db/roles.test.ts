import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { affected, asUser, errorCode, member, newEstablishment, newUser, platformAdmin, root } from './helpers'

const DENIED = '42501'

describe('papéis', () => {
  it('o gerente cuida de quem está abaixo dele, e nunca do dono, de outro gerente ou de si mesmo', async () => {
    const est = await newEstablishment()
    const owner = await member(est, 'owner'), manager = await member(est, 'manager'), peer = await member(est, 'manager'), waiter = await member(est, 'waiter')
    const setRole = (target: string, role: string) => sql`update public.memberships set role = ${role} where establishment_id = ${est} and user_id = ${target}`
    expect(await affected(manager, setRole(waiter, 'cashier'))).toBe(1)
    for (const role of ['manager', 'owner']) expect(await errorCode(asUser(manager, setRole(waiter, role)))).toBe(DENIED)
    for (const target of [owner, peer, manager]) {
      expect(await affected(manager, setRole(target, 'bar'))).toBe(0)
      expect(await affected(manager, sql`delete from public.memberships where user_id = ${target}`)).toBe(0)
    }
    expect(await errorCode(asUser(manager, sql`select public.add_staff(${est}, ${await newUser()}, 'manager')`))).toBe(DENIED)
    expect(await affected(manager, sql`update public.establishments set auto_approve_enabled = false where id = ${est}`)).toBe(1)
    expect(await affected(manager, sql`delete from public.memberships where user_id = ${waiter}`)).toBe(1)
  })

  it.each(['cashier', 'waiter', 'kitchen', 'bar'] as const)('%s não altera logins nem configurações', async (role) => {
    const est = await newEstablishment()
    await member(est, 'owner')
    const user = await member(est, role)
    const other = await member(est, 'waiter')
    expect(await affected(user, sql`update public.memberships set role = 'manager' where establishment_id = ${est}`)).toBe(0)
    expect(await affected(user, sql`delete from public.memberships where user_id = ${other}`)).toBe(0)
    expect(await affected(user, sql`update public.establishments set auto_approve_enabled = false where id = ${est}`)).toBe(0)
    const novo = await newUser()
    expect(await errorCode(asUser(user, sql`insert into public.memberships (establishment_id, user_id, role) values (${est}, ${novo}, 'bar')`))).toBe(DENIED)
  })

  it('nasce com aprovação automática ligada e prazo de 5 minutos', async () => {
    const est = await newEstablishment()
    const owner = await member(est, 'owner')
    const [row] = await asUser(owner, sql`select auto_approve_enabled, auto_approve_minutes from public.establishments where id = ${est}`)
    expect(row).toEqual({ auto_approve_enabled: true, auto_approve_minutes: 5 })
  })

  it('recusa prazo fora de 1 a 60 minutos', async () => {
    const est = await newEstablishment()
    const owner = await member(est, 'owner')
    for (const n of [0, 61]) {
      expect(await errorCode(asUser(owner, sql`update public.establishments set auto_approve_minutes = ${n} where id = ${est}`))).toBe('23514')
    }
  })

  it('a mudança de configuração vai para a auditoria, que ninguém altera', async () => {
    const est = await newEstablishment()
    const owner = await member(est, 'owner')
    await asUser(owner, sql`update public.establishments set auto_approve_enabled = false, auto_approve_minutes = 10 where id = ${est}`)
    const rows = await asUser(owner, sql`select actor_id, action, details from public.audit_log where establishment_id = ${est} and action = 'establishment.update'`)
    expect(rows).toHaveLength(1)
    expect(rows[0].actor_id).toBe(owner)
    expect(rows[0].details).toMatchObject({ auto_approve_enabled: false, auto_approve_minutes: 10 })
    expect(await errorCode(asUser(owner, sql`delete from public.audit_log`))).toBe(DENIED)
    expect(await errorCode(asUser(owner, sql`insert into public.audit_log (establishment_id, action) values (${est}, 'falso')`))).toBe(DENIED)
  })

  it('o estabelecimento nunca fica sem dono, nem pela mão do operador do banco', async () => {
    const est = await newEstablishment()
    const owner = await member(est, 'owner')
    expect(await errorCode(root`delete from public.memberships where user_id = ${owner}`)).toBe('23514')
    expect(await errorCode(root`update public.memberships set role = 'manager' where user_id = ${owner}`)).toBe('23514')
  })

  it('o dono não muda a situação da mensalidade', async () => {
    const est = await newEstablishment()
    const owner = await member(est, 'owner')
    expect(await errorCode(asUser(owner, sql`update public.establishments set status = 'active' where id = ${est}`))).toBe(DENIED)
    expect(await errorCode(asUser(owner, sql`select public.set_establishment_status(${est}, 'active')`))).toBe(DENIED)
    expect(await errorCode(asUser(owner, sql`select public.create_establishment('Outra', ${owner})`))).toBe(DENIED)
  })

  it('só a plataforma marca e vê a mensalidade, e desfazer volta à data anterior', async () => {
    const boss = await platformAdmin()
    const est = await newEstablishment()
    const owner = await member(est, 'owner')
    const mark = (user: string, change: number) => asUser(user, sql`select public.mark_fee(${est}, ${change}) as r`)
    const until = async () => (await asUser(boss, sql`select paid_until::text as d from public.billing where establishment_id = ${est}`))[0]?.d
    expect(await errorCode(mark(owner, 1))).toBe(DENIED)
    expect((await mark(boss, -1))[0].r).toBe('bad')
    await mark(boss, 1)
    const first = await until()
    await mark(boss, 1)
    expect(await until()).not.toBe(first)
    await mark(boss, -1)
    expect(await until()).toBe(first)
    expect(await asUser(owner, sql`select * from public.billing`)).toEqual([])
    expect(await errorCode(asUser(owner, sql`update public.billing set months = 100`))).toBe(DENIED)
    await mark(boss, -1)
    expect(await until()).toBeUndefined()
  })

  it('suspenso: a equipe não vê nada e o dono só vê o aviso', async () => {
    const boss = await platformAdmin()
    const owner = await newUser()
    const [{ id }] = await asUser(boss, sql`select public.create_establishment('Suspensa', ${owner}) as id`)
    const waiter = await member(id as string, 'waiter')
    await asUser(boss, sql`select public.set_establishment_status(${id}, 'suspended')`)
    expect(await asUser(waiter, sql`select * from public.establishments where id = ${id}`)).toHaveLength(1)
    expect((await asUser(waiter, sql`select private.role_in(${id}) as r`))[0].r).toBeNull()
    expect(await asUser(owner, sql`select status from public.establishments where id = ${id}`)).toEqual([{ status: 'suspended' }])
    expect(await affected(owner, sql`update public.establishments set name = 'x' where id = ${id}`)).toBe(0)
  })

  it('admin da plataforma não lê a equipe dos estabelecimentos', async () => {
    const boss = await platformAdmin()
    const est = await newEstablishment()
    await member(est, 'owner')
    expect(await asUser(boss, sql`select * from public.establishments where id = ${est}`)).toHaveLength(1)
    expect(await asUser(boss, sql`select * from public.memberships where establishment_id = ${est}`)).toEqual([])
  })
})
