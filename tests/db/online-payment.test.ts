import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/db/client'
import { accessToken, hasAccount, removeAccount, saveAccount } from '@/features/online-payment/account'
import { reconcile, startPayment } from '@/features/online-payment/charges'
import { moneyAct } from '@/features/online-payment/resolve'
import { fakeMercadoPago } from '../fake-mercado-pago'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, protectPayments, root } from './helpers'

let mp: Awaited<ReturnType<typeof fakeMercadoPago>>
beforeAll(async () => { mp = await fakeMercadoPago() })
afterAll(() => mp.close())

const tokens = { access_token: 'APP_USR-dono', refresh_token: 'TG-dono', user_id: '9', expires_in: 15_552_000, public_key: 'APP_USR-publica' }
const typed = (cents: number, parts = 1) => ({ kind: 'card', parts, cents, token: 'tok_teste_123', method: 'master', type: 'credit_card', document: { type: 'CPF', number: '12345678909' } })
const startPix = async (hash: string, body: object) => (await startPayment(hash, { kind: 'pix', ...body })).result

async function place(connected = true) {
  const id = await newEstablishment()
  const owner = await member(id, 'owner')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4001) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning qr_token`
  if (connected) expect(await saveAccount(owner, id, tokens)).toBe('ok')
  const join = async () => {
    const hash = randomUUID()
    await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
    await identifyCustomer(hash)
    return hash
  }
  const hash = await join()
  await getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])}::jsonb, '')`)
  const tab = async () => (await root`select t.status, (select coalesce(sum(p.amount_cents), 0)::int from public.payments p where p.tab_id = t.id and p.voided_at is null) as paid
    from public.tabs t where t.establishment_id = ${id}`)[0]
  // Os testes não esperam o intervalo entre consultas.
  const check = async () => {
    await root`update public.online_charges set checked_at = null where establishment_id = ${id}`
    await reconcile({ establishmentId: id })
  }
  const latest = () => mp.orders[mp.orders.length - 1]
  return { id, owner, hash, join, tab, check, latest }
}

describe('pagamento pelo celular', () => {
  it('cobra o valor da comanda com a chave do dono e fecha quando o Mercado Pago confirma', async () => {
    const p = await place()
    expect(await startPix(p.hash, { parts: 1 })).toBe('ok')
    expect(p.latest()).toMatchObject({ total_amount: '40.01', authorization: 'Bearer APP_USR-dono' })
    expect(p.latest().payer?.email).toBe(`cliente-${p.latest().external_reference}@localhost`)
    const count = mp.orders.length
    expect(await startPix(p.hash, { parts: 1 })).toBe('ok')
    expect(mp.orders.length).toBe(count)
    await p.check()
    expect(await p.tab()).toMatchObject({ status: 'open', paid: 0 })
    mp.pay(p.latest())
    await Promise.all([p.check(), p.check()])
    await p.check()
    expect(await p.tab()).toMatchObject({ status: 'closed', paid: 4001 })
    const [row] = await getDb().execute(sql`select private.session_paid(${p.hash}) as r`)
    expect(row.r).toBe(true)
    const [{ r: receipt }] = await getDb().execute(sql`select private.session_receipt(${p.hash}) as r`)
    expect(receipt).toMatchObject({ total: 4001, payments: [{ method: 'pix', cents: 4001, received: null }] })
    const [{ r: other }] = await getDb().execute(sql`select private.session_receipt('outro') as r`)
    expect(other).toBeNull()
  })
  it('valor ou referência diferente do que foi cobrado não vale como pagamento', async () => {
    const p = await place()
    await startPix(p.hash, { parts: 1 })
    mp.pay(p.latest())
    p.latest().total_amount = '0.01'
    await p.check()
    p.latest().total_amount = '40.01'
    p.latest().external_reference = randomUUID()
    await p.check()
    expect(await p.tab()).toMatchObject({ status: 'open', paid: 0 })
  })
  it('duas pessoas dividem sem pagar duas vezes a mesma parte', async () => {
    const p = await place()
    const friend = await p.join()
    expect(await startPix(p.hash, { parts: 2 })).toBe('ok')
    expect(p.latest().total_amount).toBe('20.01')
    expect(await startPix(friend, { parts: 1 })).toBe('ok')
    expect(p.latest().total_amount).toBe('20.00')
    expect(await startPix(await p.join(), { parts: 1 })).toBe('waiting')
  })
  /** A equipe recebe a comanda inteira com o Pix dela em aberto, e o Pix cai depois. */
  async function payBoth(level: 'online' | 'completa' | null) {
    const p = await place()
    if (level) await protectPayments(p.id, level)
    await startPix(p.hash, { parts: 1 })
    const [tab] = await root`select id from public.tabs where establishment_id = ${p.id}`
    const [{ r: received }] = await asUser(p.owner, sql`select public.add_payment(${tab.id}, 'cash', 4001, ${randomUUID()}) as r`)
    mp.pay(p.latest())
    await p.check()
    return { received, tab: await p.tab() }
  }
  it.each([null, 'online'] as const)('com a proteção %s, Pix que cai depois de a comanda fechar continua registrado', async (level) => {
    expect(await payBoth(level)).toMatchObject({ received: 'closed', tab: { status: 'closed', paid: 8002 } })
  })
  it('em completa, a equipe não recebe o valor do Pix em aberto, e ele entra uma vez só', async () => {
    expect(await payBoth('completa')).toMatchObject({ received: 'bad', tab: { status: 'closed', paid: 4001 } })
  })
  it('Pix que cai depois da baixa entra como recuperação pela consulta de sempre', async () => {
    const p = await place()
    await startPix(p.hash, { parts: 1 })
    const [{ id: tabId }] = await root`select id from public.tabs where establishment_id = ${p.id}`
    const [{ id: chargeId }] = await root`select id from public.online_charges where tab_id = ${tabId}`
    const why = 'Cliente foi embora sem pagar a conta'
    await asUser(p.owner, sql`select public.release_tab(${tabId}, ${why}) as r`)
    await getDb().execute(sql`select private.move_charge(${chargeId}, 'not_charged', 'manual')`)
    const [{ id: debtId }] = await root`select id from public.tab_debts where tab_id = ${tabId}`
    expect(await moneyAct(p.owner, p.id, { kind: 'write-off', id: debtId, classification: 'cortesia', reason: why, evidence: why })).toEqual({ result: 'ok' })
    mp.pay(p.latest())
    await Promise.all([p.check(), p.check()])
    expect(await p.tab()).toMatchObject({ status: 'closed', paid: 4001 })
    expect(Array.from(await root`select kind, written_off_cents, classification from public.tab_debt_moves where tab_id = ${tabId} and kind = 'recovery'`))
      .toEqual([{ kind: 'recovery', written_off_cents: -4001, classification: 'cortesia' }])
  })
  it('minha parte cobra só o que a pessoa pediu e fica no nome dela', async () => {
    const p = await place()
    const other = await p.join()
    expect(await startPix(other, { parts: 0 })).not.toBe('ok')
    expect(await startPix(p.hash, { parts: 0 })).toBe('ok')
    expect(p.latest().total_amount).toBe('40.01')
    mp.pay(p.latest())
    await p.check()
    const [payment] = await root`select p.amount_cents, c.token_hash from public.payments p join public.customer_sessions c on c.id = p.payer_id where p.establishment_id = ${p.id}`
    expect(payment).toMatchObject({ amount_cents: 4001, token_hash: p.hash })
  })
  it('Pix com erro 500 fica incerto e aceita nova tentativa; sem conta ou com entrada ruim nada é cobrado', async () => {
    const p = await place()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mp.state.failOrders = true
    expect(await startPix(p.hash, { parts: 1 })).toBe('unknown')
    mp.state.failOrders = false
    log.mockRestore()
    expect(await startPix(p.hash, { parts: 1 })).toBe('ok')
    expect(await startPix(p.hash, { parts: 4 })).toBe('invalid')
    expect(await startPix(randomUUID(), { parts: 1 })).toBe('session')
    expect(await startPix((await place(false)).hash, { parts: 1 })).toBe('off')
  })
  it('recusa do Mercado Pago é dita ao cliente e registrada com o motivo, sem e-mail nem números', async () => {
    const p = await place()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mp.state.refuseOrders = true
      expect(await startPix(p.hash, { parts: 1 })).toBe('refused')
      const line = log.mock.calls.flat().join(' ')
      expect(line).toContain('http 402')
      expect(line).toContain('high_risk')
      expect(line).not.toMatch(/@|cliente-|PAY01|ORD01|APP_USR/)
    } finally {
      mp.state.refuseOrders = false
      log.mockRestore()
    }
    expect(await startPix(p.hash, { parts: 1 })).toBe('ok')
  })
  it('só o dono conecta e desconecta; ninguém lê as chaves, que ficam cifradas', async () => {
    const p = await place(false)
    const other = await place(false)
    for (const user of [await member(p.id, 'manager'), await member(p.id, 'cashier'), other.owner]) {
      expect(await saveAccount(user, p.id, tokens)).toBe('forbidden')
      expect(await removeAccount(user, p.id)).toBe('forbidden')
    }
    await saveAccount(p.owner, p.id, tokens)
    expect(await hasAccount(p.owner, p.id)).toBe(true)
    expect(await errorCode(asUser(p.owner, sql`select * from public.payment_accounts`))).toBe('42501')
    expect(await errorCode(asUser(p.owner, sql`select * from public.online_charges`))).toBe('42501')
    expect(await errorCode(asUser(p.owner, sql`select private.payment_token(${p.id})`))).toBe('42501')
    expect(await errorCode(asUser(p.owner, sql`select private.charge_paid(${randomUUID()})`))).toBe('42501')
    const [row] = await root`select access_token, refresh_token from public.payment_accounts where establishment_id = ${p.id}`
    expect(`${row.access_token}${row.refresh_token}`).not.toMatch(/APP_USR|TG-/)
    await startPix(p.hash, { parts: 1 })
    expect(await removeAccount(p.owner, p.id)).toBe('pix_open')
    await root`update public.online_charges set status = 'ended' where establishment_id = ${p.id}`
    expect(await removeAccount(p.owner, p.id)).toBe('ok')
    expect(await accessToken(p.id)).toBeNull()
  })
  it('renova a chave perto do vencimento, uma vez só', async () => {
    const p = await place()
    await root`update public.payment_accounts set expires_at = now() + interval '5 days' where establishment_id = ${p.id}`
    const before = mp.grants.length
    const used = await Promise.all([accessToken(p.id), accessToken(p.id)])
    expect(mp.grants.length).toBe(before + 1)
    expect(mp.grants[before]).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'TG-dono' })
    expect(used).toContain(`APP_USR-${before + 1}`)
    expect(await accessToken(p.id)).toBe(`APP_USR-${before + 1}`)
  })
  it('o dono não tira da conta um Pix que caiu', async () => {
    const p = await place()
    await startPix(p.hash, { parts: 2 })
    mp.pay(p.latest())
    await p.check()
    const [payment] = await root`select id from public.payments where establishment_id = ${p.id}`
    expect((await asUser(p.owner, sql`select public.void_payment(${payment.id}) as r`))[0].r).toBe('forbidden')
  })
  it('cartão digitado na tela é cobrado na hora, à vista, e fecha a comanda', async () => {
    const p = await place()
    expect(await startPayment(p.hash, typed(4001))).toEqual({ result: 'ok' })
    expect(p.latest()).toMatchObject({ total_amount: '40.01', method: { id: 'master', type: 'credit_card', token: 'tok_teste_123', installments: 1 } })
    expect(p.latest().payer?.identification).toEqual({ type: 'CPF', number: '12345678909' })
    expect(await p.tab()).toMatchObject({ status: 'closed', paid: 4001 })
    expect((await root`select method from public.payments where establishment_id = ${p.id}`)[0].method).toBe('card')
  })
  it('cartão recusado não cobra e pode tentar de novo; valor que mudou não é cobrado', async () => {
    const p = await place()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mp.state.refuseOrders = true
    expect(await startPayment(p.hash, typed(4001))).toEqual({ result: 'refused' })
    mp.state.refuseOrders = false
    log.mockRestore()
    const count = mp.orders.length
    expect(await startPayment(p.hash, typed(5000))).toEqual({ result: 'changed' })
    expect(mp.orders.length).toBe(count)
    expect(await startPayment(p.hash, typed(4001))).toEqual({ result: 'ok' })
  })
  it('cartão em análise não cobra outro; confirma depois', async () => {
    const p = await place()
    mp.state.card = 'review'
    expect(await startPayment(p.hash, typed(4001))).toEqual({ result: 'review' })
    const count = mp.orders.length
    expect(await startPayment(p.hash, typed(4001))).toEqual({ result: 'review' })
    expect(mp.orders.length).toBe(count)
    mp.state.card = 'paid'
    mp.pay(p.latest())
    await p.check()
    expect(await p.tab()).toMatchObject({ status: 'closed', paid: 4001 })
  })
  it('cartão sem resposta vai uma vez só e trava outra tentativa', async () => {
    const p = await place()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mp.state.card = 'lost'
    const count = mp.orders.length
    const sends = () => mp.requests.filter((r) => r.method === 'POST').length
    const before = sends()
    expect(await startPayment(p.hash, typed(4001))).toEqual({ result: 'unknown' })
    expect(sends()).toBe(before + 1)
    expect(mp.orders.length).toBe(count + 1)
    mp.state.card = 'paid'
    log.mockRestore()
    expect(await startPayment(p.hash, typed(4001))).toEqual({ result: 'waiting' })
    expect(mp.orders.length).toBe(count + 1)
  })
  it('cobra o valor digitado e não aceita mais do que falta', async () => {
    const p = await place()
    expect(await startPix(p.hash, { cents: 5000 })).toBe('changed')
    expect(await startPix(p.hash, { cents: 1234 })).toBe('ok')
    expect(p.latest().total_amount).toBe('12.34')
  })
  it('meio desconhecido é recusado', async () => {
    const p = await place()
    expect(await startPayment(p.hash, { kind: 'boleto', parts: 1 })).toEqual({ result: 'invalid' })
    expect(await startPayment(p.hash, { ...typed(4001), token: '' })).toEqual({ result: 'invalid' })
  })
  it('com o pagamento pelo cliente desligado, a mesa não cobra nem escolhe dinheiro ou maquininha; só o dono muda', async () => {
    const p = await place()
    const manager = await member(p.id, 'manager')
    expect(await errorCode(asUser(manager, sql`update public.establishments set customer_pays = false where id = ${p.id}`))).toBe('42501')
    await asUser(p.owner, sql`update public.establishments set customer_pays = false where id = ${p.id}`)
    expect(await startPix(p.hash, { parts: 1 })).toBe('off')
    const ask = async (cash: number | null, card: boolean) => (await getDb().execute(sql`select private.request_bill(${p.hash}, ${cash}, ${card}) as r`))[0].r
    expect(await ask(0, false)).toBe('off')
    expect(await ask(null, true)).toBe('off')
    expect(await ask(null, false)).toBe('ok')
  })
  it('pedir a maquininha aparece para a equipe e some quando recebe', async () => {
    const p = await place()
    await getDb().execute(sql`select private.request_bill(${p.hash}, ${null}, ${true}, ${1500})`)
    const person = async () => (await asUser(p.owner, sql`select public.list_tabs(${p.id}) as r`))[0].r as { id: string; people: { id: string; card: boolean }[] }[]
    const [tab] = await person()
    expect(tab.people[0]).toMatchObject({ card: true, wants: 1500 })
    const [{ r: feed }] = await asUser(p.owner, sql`select public.staff_feed(${p.id}) as r`)
    expect((feed as { alerts: string[] }).alerts.some((a) => a.startsWith('maquininha:'))).toBe(true)
    await asUser(p.owner, sql`select public.add_payment(${tab.id}, 'card', 1000, ${randomUUID()}, ${tab.people[0].id})`)
    expect((await person())[0].people[0].card).toBe(false)
  })
})

// Os casos acima que a SPEC lista como conflitantes ("Impacto nos testes atuais"), com a proteção ligada.
describe('pagamento pelo celular no nível online', () => {
  const protectedPlace = async () => {
    const p = await place()
    await protectPayments(p.id, 'online')
    return p
  }

  it('Pix com erro 500 que não criou a ordem segue reservado, mesmo depois da conciliação', async () => {
    const p = await protectedPlace()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mp.state.failOrders = true
    expect(await startPix(p.hash, { parts: 1 })).toBe('unknown')
    mp.state.failOrders = false
    log.mockRestore()
    const count = mp.orders.length
    expect(await startPix(p.hash, { parts: 1 })).toBe('waiting')
    // Busca vazia não é prova.
    await p.check()
    expect(await startPix(p.hash, { parts: 1 })).toBe('waiting')
    expect(mp.orders.length).toBe(count)
  })

  it('Pix com erro 500 que criou a ordem volta a aparecer depois da conciliação', async () => {
    const p = await protectedPlace()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mp.state.send = [{ status: 500, applied: true }]
    expect(await startPix(p.hash, { parts: 1 })).toBe('unknown')
    log.mockRestore()
    const count = mp.orders.length
    expect(await startPix(p.hash, { parts: 1 })).toBe('waiting')
    await p.check()
    expect(await startPix(p.hash, { parts: 1 })).toBe('ok')
    expect(mp.orders.length).toBe(count)
  })

  it('a terceira pessoa espera, sem limite de idade', async () => {
    const p = await protectedPlace()
    expect(await startPix(p.hash, { parts: 2 })).toBe('ok')
    expect(await startPix(await p.join(), { parts: 1 })).toBe('ok')
    await root`update public.online_charges set created_at = created_at - interval '11 minutes' where establishment_id = ${p.id}`
    expect(await startPix(await p.join(), { parts: 1 })).toBe('waiting')
  })

  it('a equipe ainda recebe o valor com Pix aberto, e o Pix que cai depois continua registrado', async () => {
    const p = await protectedPlace()
    await startPix(p.hash, { parts: 1 })
    const [tab] = await root`select id from public.tabs where establishment_id = ${p.id}`
    await asUser(p.owner, sql`select public.add_payment(${tab.id}, 'cash', 4001, ${randomUUID()})`)
    mp.pay(p.latest())
    await p.check()
    expect(await p.tab()).toMatchObject({ status: 'closed', paid: 8002 })
  })
})
