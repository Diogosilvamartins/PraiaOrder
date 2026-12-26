import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { notify, publicKey, subscribe, unsubscribe, type Send } from '@/features/push/push'
import { asUser, errorCode, member, newEstablishment, root } from './helpers'

const device = () => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } })
const waiting = (est: string) => root`
  insert into public.waitlist_entries (establishment_id, name, party_size) values (${est}, 'Ana', 2)`

describe('aviso com o celular bloqueado', () => {
  it('manda só a novidade, uma vez, e para de avisar quem saiu', async () => {
    const est = await newEstablishment()
    const waiter = await member(est, 'waiter')
    await waiting(est)
    const input = device()
    expect(await subscribe(waiter, est, input)).toBe('ok')
    const deliver = vi.fn<Send>(async () => {})
    // O que já estava na tela quando ligou não vira aviso.
    await notify({ establishmentId: est }, deliver)
    expect(deliver).not.toHaveBeenCalled()
    await waiting(est)
    await notify({ establishmentId: est }, deliver)
    await notify({ establishmentId: est }, deliver)
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(JSON.parse(deliver.mock.calls[0][1])).toEqual({ body: 'Alguém entrou na fila', url: `/e/${est}` })
    await root`delete from public.memberships where user_id = ${waiter}`
    await waiting(est)
    await notify({ establishmentId: est }, deliver)
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(await root`select 1 from public.push_subscriptions where establishment_id = ${est}`).toHaveLength(0)
  })

  it('só a equipe se inscreve, e sair da conta desliga', async () => {
    const est = await newEstablishment()
    const outsider = await member(await newEstablishment(), 'owner')
    expect(await subscribe(outsider, est, device())).toBe('forbidden')
    expect(await errorCode(asUser(outsider, sql`select public.save_push_subscription(${est}, ${device().endpoint}, 'p', 'a', '{}')`))).toBe('42501')
    expect(await subscribe(outsider, est, { ...device(), endpoint: 'https://evil.example/x' })).toBe('bad')
    const waiter = await member(est, 'waiter')
    await subscribe(waiter, est, device())
    await unsubscribe(waiter, null)
    expect(await root`select 1 from public.push_subscriptions where user_id = ${waiter}`).toHaveLength(0)
  })

  it('a chave é criada uma vez e não muda', async () => {
    const first = await publicKey()
    expect(first).toMatch(/^[\w-]{80,}$/)
    expect(await publicKey()).toBe(first)
  })
})
