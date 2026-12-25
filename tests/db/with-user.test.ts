import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { withUser } from '@/db/with-user'
import { asUser, member, newEstablishment } from './helpers'

describe('withUser', () => {
  it('chamadas concorrentes não trocam de identidade', async () => {
    const users = await Promise.all(Array.from({ length: 4 }, async () => {
      const est = await newEstablishment()
      return { est, id: await member(est, 'owner') }
    }))
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => asUser(users[i % 4].id, sql`select id from public.establishments`)))
    results.forEach((r, i) => expect(r).toEqual([{ id: users[i % 4].est }]))
  })
  it('um erro não deixa o usuário preso na conexão', async () => {
    const est = await newEstablishment()
    const owner = await member(est, 'owner')
    await expect(withUser(owner, async () => { throw new Error('falha') })).rejects.toThrow('falha')
    const { getDb } = await import('@/db/client')
    for (let i = 0; i < 6; i++) {
      const [row] = await getDb().execute(sql`select current_user as u, current_setting('request.jwt.claims', true) as c`)
      expect(row.u).toBe('app_server')
      expect(row.c || null).toBeNull()
    }
  })
  it('recusa identificador que não é UUID', async () => {
    await expect(withUser("x'; drop table memberships; --", async () => 1)).rejects.toThrow('userId')
  })
})
