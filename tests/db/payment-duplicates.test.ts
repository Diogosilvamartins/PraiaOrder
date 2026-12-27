/**
 * Falhas esperadas dos defeitos de cobrança duplicada (SPEC pagamentos-duplicados-mercado-pago).
 * A preparação fica no `beforeAll`, que guarda o valor observado: se ela quebrar, a suíte fica vermelha.
 * Cada `it.fails` tem só a asserção do defeito, e a fase citada no nome o troca por `it`, sem mudar a asserção.
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/db/client'
import { hashToken, newToken } from '@/features/customer/session'
import { placeDelivery } from '@/features/delivery/delivery'
import { removeAccount, saveAccount } from '@/features/online-payment/account'
import { reconcile, startPayment, type PayResult } from '@/features/online-payment/charges'
import { pdvAct } from '@/features/pdv/pdv'
import { act, listTabs, type ActResult } from '@/features/service/staff'
import { fakeMercadoPago, type FakeOrder } from '../fake-mercado-pago'
import { asUser, identifyCustomer, member, newEstablishment, protectPayments, root } from './helpers'

let mp: Awaited<ReturnType<typeof fakeMercadoPago>>
beforeAll(async () => {
  mp = await fakeMercadoPago()
  // As cobranças que falham de propósito são registradas em log pelo app.
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterAll(async () => {
  vi.restoreAllMocks()
  await mp.close()
})

const tokens = { access_token: 'APP_USR-dono', refresh_token: 'TG-dono', user_id: '9', expires_in: 15_552_000, public_key: 'APP_USR-publica' }
const typed = (cents: number) => ({ kind: 'card', parts: 1, cents, token: 'tok_teste_123', method: 'master', type: 'credit_card', document: { type: 'CPF', number: '12345678909' } })
const card = async (hash: string, cents = 4001) => (await startPayment(hash, typed(cents))).result
const pix = async (hash: string) => (await startPayment(hash, { kind: 'pix', parts: 1 })).result

/** Mesa com um pedido por preço (um só, de R$ 40,01, por padrão), conta conectada e o servidor de teste no comportamento padrão. */
async function place(prices = [4001]) {
  Object.assign(mp.state, { card: 'paid', send: [] })
  const id = await newEstablishment()
  const owner = await member(id, 'owner')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const addProduct = async (cents: number) => (await root`insert into public.products (establishment_id, category_id, name, price_cents)
    values (${id}, ${category.id}, ${`Isca ${cents}`}, ${cents}) returning id`)[0].id as string
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning id, qr_token`
  expect(await saveAccount(owner, id, tokens)).toBe('ok')
  const join = async () => {
    const hash = randomUUID()
    await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
    await identifyCustomer(hash)
    return hash
  }
  const hash = await join()
  for (const cents of prices) {
    const items = JSON.stringify([{ productId: await addProduct(cents), quantity: 1, optionIds: [] }])
    await getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${items}::jsonb, '')`)
  }
  const [{ id: tabId }] = await root`select id from public.tabs where establishment_id = ${id}`
  const tab = async () => (await root`select t.status, (select coalesce(sum(p.amount_cents), 0)::int from public.payments p where p.tab_id = t.id and p.voided_at is null) as paid
    from public.tabs t where t.id = ${tabId}`)[0]
  const charges = async () => Array.from(await root`select status, kind, amount_cents, expires_at from public.online_charges where tab_id = ${tabId} order by created_at`)
  /** Os testes não esperam o intervalo entre consultas. */
  const check = async () => {
    await root`update public.online_charges set checked_at = null where establishment_id = ${id}`
    await reconcile({ establishmentId: id })
  }
  /** Faz as cobranças parecerem criadas há `minutes` minutos. */
  const age = async (minutes: number) => {
    await root`update public.online_charges set created_at = created_at - make_interval(mins => ${minutes}),
      expires_at = expires_at - make_interval(mins => ${minutes}) where establishment_id = ${id}`
  }
  const latest = (): FakeOrder => mp.orders[mp.orders.length - 1]
  return { id, owner, hash, join, addProduct, spot: spot.id as string, tabId: tabId as string, tab, charges, check, age, latest }
}

/** Cartão enviado, cobrado no Mercado Pago e sem resposta para o app. */
async function lostCard(protect = false) {
  const p = await place()
  if (protect) await protectPayments(p.id, 'online')
  mp.state.card = 'lost'
  const before = mp.orders.length
  const result = await card(p.hash)
  const order = p.latest()
  const sent = mp.orders.length - before
  mp.state.card = 'paid'
  return { p, result, order, sent }
}

/** Cartão que o Mercado Pago deixou em análise. */
async function reviewCard(protect = false) {
  const p = await place()
  if (protect) await protectPayments(p.id, 'online')
  mp.state.card = 'review'
  const result = await card(p.hash)
  const order = p.latest()
  mp.state.card = 'paid'
  return { p, result, order }
}

/** Quantas ordens novas o Mercado Pago recebeu durante `action`. */
async function newOrders(action: () => Promise<unknown>) {
  const before = mp.orders.length
  await action()
  return mp.orders.length - before
}

const scenarioOfLostCard = (s: () => Awaited<ReturnType<typeof lostCard>>) => {
  expect(s().result).toBe('unknown')
  expect(s().sent).toBe(1)
  expect(s().order).toMatchObject({ status: 'processed', status_detail: 'accredited', total_amount: '40.01' })
}

describe('H1a: cartão sem resposta e cobrado', () => {
  let s: Awaited<ReturnType<typeof lostCard>>
  let before: unknown, after: unknown
  beforeAll(async () => {
    s = await lostCard()
    before = await s.p.tab()
    await s.p.check()
    after = await s.p.tab()
  })
  it('H1a, cenário: o Mercado Pago cobrou e a comanda ficou sem o pagamento', () => {
    scenarioOfLostCard(() => s)
    expect(before).toMatchObject({ status: 'open', paid: 0 })
  })
  it.fails('H1a [converte na Fase 4]: entra na comanda após a conciliação', () => {
    expect(after).toMatchObject({ status: 'closed', paid: 4001 })
  })
})

describe('H1b: cartão sem resposta, depois Pix', () => {
  let s: Awaited<ReturnType<typeof lostCard>>
  let created: number
  beforeAll(async () => {
    s = await lostCard(true)
    created = await newOrders(() => pix(s.p.hash))
  })
  it('H1b, cenário: o primeiro cartão foi cobrado sem resposta', () => scenarioOfLostCard(() => s))
  it.fails('H1b [converte na Fase 12]: impede Pix da mesma sessão', () => {
    expect(created).toBe(0)
  })
})

describe('H1c: cartão sem resposta há 11 minutos, depois outro cartão', () => {
  let s: Awaited<ReturnType<typeof lostCard>>
  let early: PayResult, created: number
  beforeAll(async () => {
    s = await lostCard(true)
    early = await card(s.p.hash)
    await s.p.age(11)
    created = await newOrders(() => card(s.p.hash))
  })
  it('H1c, cenário: antes dos 10 minutos o segundo cartão espera', () => {
    scenarioOfLostCard(() => s)
    expect(early).toBe('waiting')
  })
  it.fails('H1c [converte na Fase 12]: impede outro cartão depois de 11 minutos', () => {
    expect(created).toBe(0)
  })
})

describe('H2a: cartão em análise, depois Pix', () => {
  let s: Awaited<ReturnType<typeof reviewCard>>
  let created: number
  beforeAll(async () => {
    s = await reviewCard(true)
    created = await newOrders(() => pix(s.p.hash))
  })
  it('H2a, cenário: o cartão está em análise no Mercado Pago', () => {
    expect(s.result).toBe('review')
    expect(s.order).toMatchObject({ status: 'processing', total_amount: '40.01' })
  })
  it.fails('H2a [converte na Fase 12]: cartão em análise impede Pix', () => {
    expect(created).toBe(0)
  })
})

describe('H2b: cartão em análise, depois cartão de outro valor', () => {
  let s: Awaited<ReturnType<typeof reviewCard>>
  let same: PayResult, created: number
  beforeAll(async () => {
    s = await reviewCard(true)
    same = await card(s.p.hash)
    created = await newOrders(() => card(s.p.hash, 1000))
  })
  it('H2b, cenário: o cartão do mesmo valor não é cobrado de novo', () => {
    expect(s.result).toBe('review')
    expect(same).toBe('review')
  })
  it.fails('H2b [converte na Fase 12]: cartão em análise impede cartão de outro valor', () => {
    expect(created).toBe(0)
  })
})

describe('D1: reserva de outra pessoa', () => {
  let first: PayResult, early: PayResult, created: number
  beforeAll(async () => {
    const p = await place()
    await protectPayments(p.id, 'online')
    const friend = await p.join()
    first = await pix(p.hash)
    early = await pix(friend)
    await p.age(11)
    created = await newOrders(() => pix(friend))
  })
  it('D1, cenário: enquanto a reserva conta, a outra pessoa espera', () => {
    expect(first).toBe('ok')
    expect(early).toBe('waiting')
  })
  it.fails('D1 [converte na Fase 12]: a reserva de outra sessão vale depois de 11 minutos', () => {
    expect(created).toBe(0)
  })
})

describe('D3: dois Pix simultâneos da mesma sessão', () => {
  const runs: { results: PayResult[]; orders: number }[] = []
  beforeAll(async () => {
    for (let i = 0; i < 20; i++) {
      const p = await place()
      await protectPayments(p.id, 'online')
      let results: PayResult[] = []
      const orders = await newOrders(async () => {
        // A barreira segura o primeiro envio até o segundo chegar; quem não envia a solta ao terminar.
        const release = mp.hold()
        results = await Promise.all([pix(p.hash).finally(release), pix(p.hash).finally(release)])
      })
      runs.push({ results, orders })
    }
  }, 120_000)
  it('D3, cenário: 20 corridas geram Pix e todas dão o mesmo resultado', () => {
    expect(runs).toHaveLength(20)
    for (const run of runs) expect(run.results).toContain('ok')
    expect(new Set(runs.map((run) => run.orders)).size).toBe(1)
  })
  it.fails('D3 [converte na Fase 12]: deixam 1 cobrança só', () => {
    expect(runs.map((run) => run.orders)).toEqual(Array(20).fill(1))
  })
})

describe('D4: cartão recusado depois da análise', () => {
  let s: Awaited<ReturnType<typeof reviewCard>>
  let tab: unknown, retry: PayResult
  beforeAll(async () => {
    s = await reviewCard()
    mp.set(s.order, 'failed', 'failed')
    await s.p.check()
    tab = await s.p.tab()
    retry = await card(s.p.hash)
  })
  it('D4, cenário: o Mercado Pago recusou o cartão que estava em análise', () => {
    expect(s.result).toBe('review')
    expect(s.order).toMatchObject({ status: 'failed' })
    expect(tab).toMatchObject({ status: 'open', paid: 0 })
  })
  it.fails('D4 [converte na Fase 3]: libera outra tentativa na primeira consulta', () => {
    expect(retry).toBe('ok')
  })
})

describe('D5: cartão respondido com action_required', () => {
  let order: FakeOrder, status: string, tab: unknown
  beforeAll(async () => {
    const p = await place()
    mp.state.card = 'action_required'
    await card(p.hash)
    order = p.latest()
    status = (await p.charges())[0].status
    tab = await p.tab()
  })
  it('D5, cenário: a ordem existe no Mercado Pago aguardando uma ação', () => {
    expect(order).toMatchObject({ status: 'action_required', total_amount: '40.01' })
    expect(tab).toMatchObject({ status: 'open', paid: 0 })
  })
  it.fails('D5 [converte na Fase 3]: a cobrança continua não resolvida', () => {
    expect(['creating', 'pending']).toContain(status)
  })
})

describe('D6: recusa no reenvio de um cartão sem resposta', () => {
  let order: FakeOrder, status: string, tab: unknown
  beforeAll(async () => {
    const p = await place()
    // O primeiro envio é cobrado e fica sem resposta; um segundo, se houver, recebe 402.
    mp.state.send = [{ applied: true }, { status: 402 }]
    await card(p.hash)
    order = p.latest()
    status = (await p.charges())[0].status
    tab = await p.tab()
    mp.state.send = []
  })
  it('D6, cenário: o Mercado Pago cobrou o primeiro envio', () => {
    expect(order).toMatchObject({ status: 'processed', status_detail: 'accredited' })
    expect(tab).toMatchObject({ status: 'open', paid: 0 })
  })
  it.fails('D6 [converte na Fase 3]: o 402 não encerra a cobrança', () => {
    expect(status).not.toBe('ended')
  })
})

describe('D8: divisão da conta com cobrança sem resultado', () => {
  let early: unknown, late: unknown
  beforeAll(async () => {
    const p = await place()
    await protectPayments(p.id, 'online')
    await pix(p.hash)
    const split = async () => (await asUser(p.owner, sql`select public.split_tab(${p.tabId}, '{}'::uuid[]) as r`))[0].r
    early = await split()
    await p.age(11)
    late = await split()
  })
  it('D8, cenário: com o Pix recém-criado a divisão está travada', () => {
    expect(early).toBe('locked')
  })
  it.fails('D8 [converte na Fase 12]: continua travada depois de 11 minutos', () => {
    expect(late).toBe('locked')
  })
})

describe('D9: tela do cliente com cartão sem resposta', () => {
  let s: Awaited<ReturnType<typeof lostCard>>
  let view: { total: number; paid: number; attempt?: unknown }
  beforeAll(async () => {
    s = await lostCard(true)
    const [row] = await getDb().execute(sql`select private.customer_tab(${s.p.hash}) as r`)
    view = row.r as typeof view
  })
  it('D9, cenário: a comanda continua por pagar na tela', () => {
    scenarioOfLostCard(() => s)
    expect(view).toMatchObject({ total: 4001, paid: 0 })
  })
  it.fails('D9 [converte na Fase 12]: customer_tab devolve a tentativa incerta', () => {
    expect(view.attempt).toMatchObject({ kind: 'card', cents: 4001 })
  })
})

describe('D2a: recebimento na comanda com Pix em aberto', () => {
  let charge: unknown, received: ActResult
  beforeAll(async () => {
    const p = await place()
    await protectPayments(p.id, 'completa')
    await pix(p.hash)
    charge = (await p.charges())[0]
    received = await act(p.owner, { kind: 'pay', id: p.tabId, method: 'cash', cents: 4001, key: randomUUID() })
  })
  it('D2a, cenário: o Pix da comanda inteira está em aberto', () => {
    expect(charge).toMatchObject({ kind: 'pix', status: 'pending', amount_cents: 4001 })
  })
  it.fails('D2a [converte na Fase 22]: add_payment recusa o valor reservado', () => {
    expect(received).toBe('bad')
  })
})

describe('D2b: entrega com cobrança não resolvida', () => {
  let taken: ActResult, charge: unknown, done: string
  beforeAll(async () => {
    const id = await newEstablishment()
    const [{ queue_code: code }] = await root`update public.establishments set delivery_enabled = true, delivery_fee_cents = 500 where id = ${id} returning queue_code`
    const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
    const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
    const owner = await member(id, 'owner')
    expect(await saveAccount(owner, id, tokens)).toBe('ok')
    await protectPayments(id, 'completa')
    const token = newToken()
    const order = await placeDelivery(code, {
      key: randomUUID(), name: 'Ana', whatsapp: `739${Math.floor(10_000_000 + Math.random() * 89_999_999)}`, address: 'Rua do Porto, 12', reference: 'Portão verde',
      point: null, pay: 'online', changeFor: null, note: '', items: [{ productId: product.id, quantity: 1, optionIds: [] }],
    }, token)
    if ('error' in order) throw new Error(order.error)
    expect((await startPayment(hashToken(token), { kind: 'pix' }, { id: order.id })).result).toBe('ok')
    for (const from of ['pending', 'preparing']) {
      expect(await act(owner, { kind: 'step', id: order.id, station: 'kitchen', from, forward: true })).toBe('ok')
    }
    taken = await act(owner, { kind: 'deliver', id: order.id, step: 'take' })
    ;[charge] = await root`select status, amount_cents from public.online_charges where establishment_id = ${id}`
    done = await act(owner, { kind: 'deliver', id: order.id, step: 'done', method: 'cash' })
  })
  it('D2b, cenário: a entrega saiu com o Pix em aberto', () => {
    expect(taken).toBe('ok')
    expect(charge).toMatchObject({ status: 'pending', amount_cents: 4500 })
  })
  it.fails('D2b [converte na Fase 22]: a entrega não conclui com a cobrança não resolvida', () => {
    expect(done).toBe('pending_online')
  })
})

describe('D2c: venda do PDV em mesa com valor reservado', () => {
  // Pedidos de R$ 25,00 e R$ 15,00 e Pix dos R$ 40,00. Cancelado o de R$ 15,00, a venda nova de R$ 10,00 não cabe no disponível.
  let charge: unknown, cancelled: ActResult, total: number, sale: unknown
  beforeAll(async () => {
    const p = await place([2500, 1500])
    await protectPayments(p.id, 'completa')
    await pix(p.hash)
    charge = (await p.charges())[0]
    const [order] = await root`select id from public.orders where tab_id = ${p.tabId} and total_cents = 1500`
    cancelled = await act(p.owner, { kind: 'cancel', id: order.id })
    total = (await listTabs(p.owner, p.id))[0].total
    const cashier = await member(p.id, 'cashier')
    expect(await pdvAct(cashier, p.id, { kind: 'open', cents: 0 })).toEqual({ result: 'ok' })
    sale = await pdvAct(cashier, p.id, {
      kind: 'sale', key: randomUUID(), note: '', spotId: p.spot, place: 'Mesa 1', method: 'cash', cents: 1000, handed: false,
      items: [{ productId: await p.addProduct(1000), quantity: 1, optionIds: [] }],
    })
  })
  it('D2c, cenário: o total caiu para R$ 25,00 com R$ 40,00 reservados', () => {
    expect(charge).toMatchObject({ status: 'pending', amount_cents: 4000 })
    expect(cancelled).toBe('ok')
    expect(total).toBe(2500)
  })
  it.fails('D2c [converte na Fase 22]: a venda do PDV em mesa recusa o valor reservado', () => {
    expect(sale).toEqual({ error: 'reserved' })
  })
})

describe('D7a: desconectar com cobrança incerta vencida', () => {
  let s: Awaited<ReturnType<typeof lostCard>>
  let charge: { status: string; expires_at: Date }, removed: string
  beforeAll(async () => {
    s = await lostCard()
    await s.p.age(31)
    charge = (await s.p.charges())[0] as unknown as typeof charge
    removed = await removeAccount(s.p.owner, s.p.id)
  })
  it('D7a, cenário: a cobrança venceu sem resultado conhecido', () => {
    scenarioOfLostCard(() => s)
    expect(charge.status).toBe('creating')
    expect(charge.expires_at.getTime()).toBeLessThan(Date.now())
  })
  it.fails('D7a [converte na Fase 8]: a desconexão é recusada', () => {
    expect(removed).toBe('pix_open')
  })
})

describe('D7b: conectar outra conta com cobrança em aberto', () => {
  let charge: unknown, saved: string
  beforeAll(async () => {
    const p = await place()
    await pix(p.hash)
    charge = (await p.charges())[0]
    saved = await saveAccount(p.owner, p.id, { ...tokens, user_id: '10' })
  })
  it('D7b, cenário: há um Pix em aberto na conta atual', () => {
    expect(charge).toMatchObject({ status: 'pending', amount_cents: 4001 })
  })
  it.fails('D7b [converte na Fase 8]: a outra conta é recusada', () => {
    expect(saved).toBe('pix_open')
  })
})

describe('D12: Pix pendente que aparece parcialmente estornado', () => {
  let order: FakeOrder, payments: unknown[]
  beforeAll(async () => {
    const p = await place()
    await pix(p.hash)
    order = p.latest()
    mp.refund(order, 'partial')
    await p.check()
    payments = Array.from(await root`select amount_cents from public.payments where tab_id = ${p.tabId}`)
  })
  it('D12, cenário: o Mercado Pago informa o estorno parcial do Pix cobrado', () => {
    expect(order).toMatchObject({ status: 'processed', status_detail: 'partially_refunded', total_amount: '40.01' })
  })
  it.fails('D12 [converte na Fase 18]: o pagamento é registrado pelo valor original', () => {
    expect(payments).toEqual([{ amount_cents: 4001 }])
  })
})
