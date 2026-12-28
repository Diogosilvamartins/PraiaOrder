/**
 * Leitura da tela Pagamentos (T48, RF-24, RF-33 e UI-09 da SPEC pagamentos-duplicados-mercado-pago):
 * `money_records`. As ações são cobertas em `debt-outcomes`, `tab-excess` e `payment-revert`.
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import { listRecords, moneyAct } from '@/features/online-payment/resolve'
import { errorCode, member, newEstablishment, root } from './helpers'

const REASON = 'Cliente foi embora sem pagar a conta'
const EVIDENCE = 'Extrato de hoje, linha das 14h'

/** Comanda de R$ 40,00, sem taxa. */
async function bill() {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = 0 where id = ${id}`
  const owner = await member(id, 'owner')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning qr_token`
  const hash = randomUUID()
  await root`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`
  await root`select private.identify_customer(${hash}, 'Ana', '5573999990000')`
  await root`select private.place_order(${hash}, ${randomUUID()}::uuid, ${root.json([{ productId: product.id, quantity: 1, optionIds: [] }])}, '')`
  const [{ id: tab }] = await root`select id from public.tabs where establishment_id = ${id}`
  const pay = (cents: number) => root`insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by)
    values (${id}, ${tab}, 'cash', ${cents}, ${randomUUID()}, ${owner})`
  return { id, owner, tab: tab as string, pay }
}

/** A comanda fechada devendo tudo, como a liberação da mesa deixa. */
async function owing() {
  const p = await bill()
  await root`update public.tabs set status = 'closed', closed_at = now() where id = ${p.tab}`
  const [{ id: debt }] = await root`insert into public.tab_debts (establishment_id, tab_id) values (${p.id}, ${p.tab}) returning id`
  await root`insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, actor_id, actor_role, reason)
    values (${p.id}, ${debt}, ${p.tab}, 'released', 4000, ${p.owner}, 'owner', ${REASON})`
  return { ...p, debt: debt as string }
}

const why = { reason: REASON, evidence: EVIDENCE }

describe('money_records', () => {
  it('só dono ou gerente da própria barraca recebe algo; sem usuário não executa', async () => {
    const p = await owing()
    const other = await owing()
    expect((await listRecords(await member(p.id, 'manager'), p.id)).debts).toHaveLength(1)
    const users = [other.owner]
    for (const role of ['waiter', 'cashier', 'courier'] as const) users.push(await member(p.id, role))
    for (const user of users) expect(await listRecords(user, p.id)).toEqual({ debts: [], excess: [] })
    expect(await errorCode(getDb().execute(sql`select public.money_records(${p.id})`))).toBe('42501')
  })

  it('pendência, baixa, recuperação e reversões com o valor que volta', async () => {
    const p = await owing()
    const debt = async () => (await listRecords(p.owner, p.id)).debts[0]
    const act = async (body: object) => expect((await moneyAct(p.owner, p.id, body)).result).toBe('ok')
    expect(await debt()).toMatchObject({ id: p.debt, pending: 4000, loss: 0, courtesy: 0, received: 0, charges: 0, undo: [] })
    expect((await debt()).history).toEqual([expect.objectContaining({ kind: 'released', cents: 4000, evidence: 'sem evidência' })])

    await act({ kind: 'write-off', id: p.debt, classification: 'prejuizo', ...why })
    await act({ kind: 'receive-debt', id: p.debt, method: 'cash', cents: 1500, key: randomUUID(), ...why })
    const after = await debt()
    expect(after).toMatchObject({ pending: 0, loss: 2500, received: 1500 })
    expect(after.history.map((h) => [h.kind, h.cents])).toEqual([['released', 4000], ['written_off', 4000], ['recovery', 1500]])
    expect(after.undo).toEqual([
      expect.objectContaining({ kind: 'receive', cents: 1500, backToLoss: 1500 }),
      expect.objectContaining({ kind: 'write_off', cents: 2500, classification: 'prejuizo' }),
    ])

    await act({ kind: 'revert', id: after.undo[0].id, ...why })
    expect(await debt()).toMatchObject({ pending: 0, loss: 4000, received: 0, undo: [{ kind: 'write_off', cents: 4000 }] })
    await act({ kind: 'revert', id: (await debt()).undo[0].id, ...why })
    expect(await debt()).toMatchObject({ pending: 4000, loss: 0, undo: [] })
  })

  it('excedente aberto e resolvido, com o que dá para reverter', async () => {
    const p = await bill()
    await p.pay(4000)
    await p.pay(1000)
    const excess = async () => (await listRecords(p.owner, p.id)).excess[0]
    const first = await excess()
    expect(first).toMatchObject({ cents: 1000, returned: 0, destined: 0, disputed: false, undo: [] })
    expect((await moneyAct(p.owner, p.id, { kind: 'resolve-excess', id: first.id, outcome: 'returned', cents: 1000,
      method: 'cash', date: '2026-01-10', key: randomUUID(), ...why })).result).toBe('ok')
    const done = await excess()
    expect(done).toMatchObject({ id: first.id, cents: 0, returned: 1000, undo: [{ kind: 'returned', cents: 1000 }] })
    expect((await moneyAct(p.owner, p.id, { kind: 'revert', id: done.undo[0].id, ...why })).result).toBe('ok')
    expect(await excess()).toMatchObject({ cents: 1000, returned: 0, undo: [] })
  })

  it('a reversão de excedente mostra o que vai ficar sem desfecho, descontado o consumo novo', async () => {
    const p = await bill()
    await p.pay(4000)
    await p.pay(1000)
    const excess = async () => (await listRecords(p.owner, p.id)).excess
    expect((await moneyAct(p.owner, p.id, { kind: 'resolve-excess', id: (await excess())[0].id, outcome: 'destined', cents: 1000,
      destination: 'Gorjeta para a equipe', consent: 'Disse no balcão que deixava o troco', date: '2026-01-10', key: randomUUID(), ...why })).result).toBe('ok')
    // Consumo novo de R$ 4,00: o valor que voltar paga isso primeiro.
    await root`update public.orders set total_cents = total_cents + 400 where tab_id = ${p.tab}`
    const [done] = await excess()
    expect(done.undo).toEqual([expect.objectContaining({ kind: 'destined', cents: 1000, openBefore: 0, openAfter: 600 })])
    expect((await moneyAct(p.owner, p.id, { kind: 'revert', id: done.undo[0].id, ...why })).result).toBe('ok')
    expect((await excess())[0]).toMatchObject({ cents: 600, destined: 0 })
  })
})
