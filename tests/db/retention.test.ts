import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import { newEstablishment, root } from './helpers'

const purge = async () => {
  await root`delete from private.maintenance`
  await getDb().execute(sql`select private.purge_personal_data()`)
}
const entry = async (est: string, age: string) => (await root`
  insert into public.waitlist_entries (establishment_id, name, whatsapp, party_size, created_at)
  values (${est}, 'Ana', '5573999990000', 2, now() - ${age}::interval) returning id`)[0].id as string
const read = async (id: string) => (await root`select name, whatsapp from public.waitlist_entries where id = ${id}`)[0]

describe('dados pessoais vencem em 90 dias', () => {
  it('apaga só o que passou do prazo', async () => {
    const est = await newEstablishment()
    const old = await entry(est, '91 days')
    const recent = await entry(est, '89 days')
    await purge()
    expect(await read(old)).toEqual({ name: 'Removido', whatsapp: null })
    expect(await read(recent)).toEqual({ name: 'Ana', whatsapp: '5573999990000' })
  })

  it('limpa a sessão do cliente e o endereço da entrega encerrada', async () => {
    const est = await newEstablishment()
    const [{ id: session }] = await root`
      insert into public.customer_sessions (establishment_id, token_hash, customer_name, customer_whatsapp, created_at)
      values (${est}, gen_random_uuid()::text, 'Ana', '5573999990000', now() - interval '91 days') returning id`
    const delivery = async (number: number, status: string) => {
      const [{ id }] = await root`
        insert into public.orders (establishment_id, idempotency_key, number, spot_name, total_cents, created_at)
        values (${est}, gen_random_uuid(), ${number}, 'Delivery', 1000, now() - interval '91 days') returning id`
      await root`
        insert into public.deliveries (order_id, establishment_id, status, address, reference, lat, lng, fee_cents, pay, created_at)
        values (${id}, ${est}, ${status}, 'Rua A, 1', 'portão azul', -14.3, -39.0, 500, 'cash', now() - interval '91 days')`
      return id as string
    }
    const done = await delivery(1, 'done')
    const open = await delivery(2, 'waiting')
    await purge()
    expect((await root`select customer_name, customer_whatsapp from public.customer_sessions where id = ${session}`)[0])
      .toEqual({ customer_name: null, customer_whatsapp: null })
    const address = async (id: string) => (await root`select address, reference, lat, lng from public.deliveries where order_id = ${id}`)[0]
    expect(await address(done)).toEqual({ address: '', reference: '', lat: null, lng: null })
    expect((await address(open)).address).toBe('Rua A, 1')
  })

  it('roda uma vez por dia', async () => {
    const est = await newEstablishment()
    await purge()
    const late = await entry(est, '91 days')
    await getDb().execute(sql`select private.purge_personal_data()`)
    expect(await read(late)).toEqual({ name: 'Ana', whatsapp: '5573999990000' })
  })
})
