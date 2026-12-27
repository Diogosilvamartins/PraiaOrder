/**
 * Decisão manual sobre cobrança sem prova, registro da decisão e proteção da conta conectada
 * (T17 e T18, RF-18, RF-22, RF-40 e RF-45 da SPEC pagamentos-duplicados-mercado-pago).
 */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '@/db/client'
import { removeAccount, saveAccount } from '@/features/online-payment/account'
import { reconcile, startPayment } from '@/features/online-payment/charges'
import { moneyAct } from '@/features/online-payment/resolve'
import { MESSAGES } from '@/features/messages'
import { fakeMercadoPago } from '../fake-mercado-pago'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, root } from './helpers'

const REASON = 'Conferido no extrato do Mercado Pago'
const EVIDENCE = 'Extrato de hoje, linha das 14h'
/** Quem é da equipe e não decide sobre dinheiro. */
const STAFF = ['waiter', 'cashier', 'courier', 'bar', 'kitchen'] as const

let mp: Awaited<ReturnType<typeof fakeMercadoPago>>
beforeAll(async () => {
  mp = await fakeMercadoPago()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
beforeEach(() => { Object.assign(mp.state, { card: 'paid', send: [], cancel: [], search: [], failOrders: false }) })
afterAll(async () => {
  vi.restoreAllMocks()
  await mp.close()
})

const tokens = { access_token: 'APP_USR-dono', refresh_token: 'TG-dono', user_id: '9', expires_in: 15_552_000, public_key: 'APP_USR-publica' }
const typed = { kind: 'card', parts: 1, cents: 4000, token: 'tok_teste_123', method: 'master', type: 'credit_card', document: { type: 'CPF', number: '12345678909' } }

/** Mesa com um pedido de R$ 40,00, sem taxa de serviço, e conta conectada. */
async function place() {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = 0 where id = ${id}`
  const owner = await member(id, 'owner')
  const manager = await member(id, 'manager')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning id, qr_token`
  expect(await saveAccount(owner, id, tokens)).toBe('ok')
  const hash = randomUUID()
  await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
  await identifyCustomer(hash)
  const items = JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])
  await getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${items}::jsonb, '')`)
  const [{ id: tabId }] = await root`select id from public.tabs where establishment_id = ${id}`
  return { id, owner, manager, hash, tabId: tabId as string }
}
type Place = Awaited<ReturnType<typeof place>>

/** Faz a cobrança parecer criada há `minutes` minutos, para o prazo vencer. */
const age = (id: string, minutes = 60) => root`update public.online_charges set created_at = created_at - make_interval(mins => ${minutes}),
  expires_at = expires_at - make_interval(mins => ${minutes}), state_at = state_at - make_interval(mins => ${minutes}) where id = ${id}`

/** Cobrança enviada e marcada para resolução manual. `lost`: cartão cobrado sem resposta; `review`: cartão em análise. */
async function charge(kind: 'lost' | 'review' | 'pix', minutes = 60) {
  const p = await place()
  mp.state.card = kind === 'review' ? 'review' : 'lost'
  const before = mp.orders.length
  await startPayment(p.hash, kind === 'pix' ? { kind: 'pix', parts: 1 } : typed)
  mp.state.card = 'paid'
  expect(mp.orders.length).toBe(before + 1)
  const [{ id }] = await root`select id from public.online_charges where establishment_id = ${p.id}`
  await age(id, minutes)
  return { ...p, chargeId: id as string, order: mp.orders[before] }
}

const row = async (id: string) => (await root`select status, state, mp_order_id from public.online_charges where id = ${id}`)[0]
const seen = async (id: string) => (await root`select private.charge_state(${id}) as s`)[0].s as string
const payments = async (tab: string) => Array.from(await root`select amount_cents, charge_id from public.payments where tab_id = ${tab} and voided_at is null`)
const tabStatus = async (tab: string) => (await root`select status from public.tabs where id = ${tab}`)[0].status as string
const actions = async (id: string) => Array.from(await root`select * from public.money_actions where charge_id = ${id}`)
const transitions = async (id: string) => Array.from(await root`select to_state, origin, actor_id from public.charge_events where charge_id = ${id} order by id`)

type Decision = 'charged' | 'not_charged'
const resolve = async (user: string, id: string, decision: Decision | string, why: string | null = REASON, evidence: string | null = EVIDENCE, state?: string) =>
  (await asUser(user, sql`select public.resolve_charge(${id}, ${decision}, ${why}, ${evidence}, ${state ?? await seen(id)}) as r`))[0].r as string

/** O que o banco exige antes de "não cobrado" num Pix ainda aberto. */
async function cancelAttempt(p: { id: string; owner: string; chargeId: string }) {
  const [row] = await asUser(p.owner, sql`select public.begin_pix_cancel(${p.id}, ${p.chargeId}, ${REASON}) as r`)
  const begun = row.r as { result: string; attempt: string }
  expect(begun.result).toBe('go')
  await getDb().execute(sql`select private.finish_pix_cancel(${begun.attempt}, 'waiting')`)
}

describe('quem decide e com que texto', () => {
  let p: Awaited<ReturnType<typeof charge>>
  beforeAll(async () => { p = await charge('lost') })
  const untouched = async () => {
    expect(await row(p.chargeId)).toMatchObject({ status: 'creating', state: 'uncertain' })
    expect(await actions(p.chargeId)).toEqual([])
  }

  it('só dono ou gerente da própria barraca; os outros recebem `forbidden`', async () => {
    const other = await place()
    const others = [other.owner, other.manager]
    for (const role of STAFF) others.push(await member(p.id, role))
    for (const user of others) expect(await resolve(user, p.chargeId, 'charged')).toBe('forbidden')
    expect(await resolve(p.owner, randomUUID(), 'charged', REASON, EVIDENCE, 'uncertain')).toBe('forbidden')
    await untouched()
  })

  it.each([
    ['vazio', ''], ['só espaços', '              '], ['curto', 'conferido'], ['longo', 'a'.repeat(501)], ['ausente', null],
    ['com cartão', 'Cartão 4111 1111 1111 1111 cobrado'], ['com CPF', 'CPF 123.456.789-09 confirmou'], ['com CNPJ', 'CNPJ 12.345.678/0001-90 pagou'],
  ])('justificativa ou evidência %s é recusada com `bad`', async (_, text) => {
    expect(await resolve(p.owner, p.chargeId, 'charged', text)).toBe('bad')
    expect(await resolve(p.owner, p.chargeId, 'charged', REASON, text)).toBe('bad')
    await untouched()
  })

  it('decisão desconhecida é `bad`, e estado visto diferente é `stale`', async () => {
    expect(await resolve(p.owner, p.chargeId, 'talvez')).toBe('bad')
    expect(await resolve(p.owner, p.chargeId, 'charged', REASON, EVIDENCE, 'waiting_pix')).toBe('stale')
    await untouched()
  })

  it('cobrança sem a marca de resolução manual é `stale`', async () => {
    const young = await charge('lost', 1)
    expect(await resolve(young.owner, young.chargeId, 'charged')).toBe('stale')
    expect(await actions(young.chargeId)).toEqual([])
  })

  it('a função não é executada pelo servidor sem usuário, e o registro não é lido nem gravado pela aplicação', async () => {
    expect(await errorCode(getDb().execute(sql`select public.resolve_charge(${p.chargeId}, 'charged', ${REASON}, ${EVIDENCE}, 'uncertain')`))).toBe('42501')
    expect(await errorCode(asUser(p.owner, sql`select * from public.money_actions`))).toBe('42501')
    expect(await errorCode(asUser(p.owner, sql`insert into public.money_actions default values`))).toBe('42501')
  })
})

const totals = { total: 4000, paid: 0, refunded: 0, reserved: 4000, available: 0, pending: 0, loss: 0, courtesy: 0, excess: 0 }

describe('efeito da decisão', () => {
  it('"cobrado" registra 1 pagamento ligado à cobrança, com valores antes e depois', async () => {
    const p = await charge('lost')
    expect(await resolve(p.manager, p.chargeId, 'charged')).toBe('ok')
    expect(await row(p.chargeId)).toMatchObject({ status: 'paid', state: 'approved' })
    expect(await payments(p.tabId)).toEqual([{ amount_cents: 4000, charge_id: p.chargeId }])
    expect(await tabStatus(p.tabId)).toBe('closed')
    const [action, ...rest] = await actions(p.chargeId)
    expect(rest).toEqual([])
    expect(action).toMatchObject({
      establishment_id: p.id, tab_id: p.tabId, action: 'charge.charged', actor_id: p.manager, actor_role: 'manager',
      reason: REASON, evidence: EVIDENCE, cents: 4000, values_before: totals,
      values_after: { ...totals, paid: 4000, reserved: 0 },
    })
    expect(action.created_at).toBeInstanceOf(Date)
    expect((await transitions(p.chargeId)).at(-1)).toMatchObject({ to_state: 'approved', origin: 'manual', actor_id: p.manager })
  })

  it('"não cobrado" libera o valor sem pagamento', async () => {
    const p = await charge('lost')
    expect(await resolve(p.owner, p.chargeId, 'not_charged')).toBe('ok')
    expect(await row(p.chargeId)).toMatchObject({ status: 'ended', state: 'not_charged' })
    expect(await payments(p.tabId)).toEqual([])
    expect((await actions(p.chargeId))[0]).toMatchObject({
      action: 'charge.not_charged', values_before: totals, values_after: { ...totals, reserved: 0, available: 4000 },
    })
  })

  it('não reabre comanda encerrada', async () => {
    const p = await charge('lost')
    await root`update public.tabs set status = 'closed', closed_at = now() where id = ${p.tabId}`
    expect(await resolve(p.owner, p.chargeId, 'charged')).toBe('ok')
    expect(await tabStatus(p.tabId)).toBe('closed')
    expect(await payments(p.tabId)).toHaveLength(1)
  })

  it('o registro não é alterado nem apagado, nem pelo dono do banco', async () => {
    const p = await charge('lost')
    await resolve(p.owner, p.chargeId, 'not_charged')
    expect(await errorCode(root`update public.money_actions set reason = 'outro motivo qualquer' where charge_id = ${p.chargeId}`)).toBe('P0001')
    expect(await errorCode(root`delete from public.money_actions where charge_id = ${p.chargeId}`)).toBe('P0001')
    expect(await errorCode(root`truncate public.money_actions`)).toBe('P0001')
  })
})

describe('em análise e Pix aberto', () => {
  it('"não cobrado" é `in_review` enquanto a última confirmação for em análise, mesmo com outra leitura depois', async () => {
    const p = await charge('review')
    expect(await resolve(p.owner, p.chargeId, 'not_charged')).toBe('in_review')
    await getDb().execute(sql`select private.move_charge(${p.chargeId}, 'uncertain', 'screen')`)
    expect(await resolve(p.owner, p.chargeId, 'not_charged')).toBe('in_review')
    expect(await actions(p.chargeId)).toEqual([])
    expect(await resolve(p.owner, p.chargeId, 'charged')).toBe('ok')
  })

  it('"não cobrado" num Pix aberto só é aceito depois de um cancelamento com resultado gravado', async () => {
    const p = await charge('pix')
    expect(await resolve(p.owner, p.chargeId, 'not_charged')).toBe('stale')
    // Autorizado e ainda sem resultado não basta.
    const [begun] = await asUser(p.owner, sql`select public.begin_pix_cancel(${p.id}, ${p.chargeId}, ${REASON}) as r`)
    expect(await resolve(p.owner, p.chargeId, 'not_charged')).toBe('stale')
    await getDb().execute(sql`select private.finish_pix_cancel(${(begun.r as { attempt: string }).attempt}, 'waiting')`)
    expect(await resolve(p.owner, p.chargeId, 'not_charged')).toBe('ok')
    expect(await row(p.chargeId)).toMatchObject({ status: 'ended', state: 'not_charged' })
  })

  it('"cobrado" num Pix aberto não exige cancelamento', async () => {
    const p = await charge('pix')
    expect(await resolve(p.owner, p.chargeId, 'charged')).toBe('ok')
    expect(Array.from(await root`select 1 from public.charge_cancels where charge_id = ${p.chargeId}`)).toEqual([])
  })
})

describe('corridas', () => {
  it('2 decisões simultâneas deixam 1 válida; a outra recebe `stale`', async () => {
    for (let i = 0; i < 10; i++) {
      const p = await charge('lost')
      const state = await seen(p.chargeId)
      const results = await Promise.all([
        resolve(p.owner, p.chargeId, 'charged', REASON, EVIDENCE, state), resolve(p.manager, p.chargeId, 'not_charged', REASON, EVIDENCE, state),
      ])
      expect(results.sort()).toEqual(['ok', 'stale'])
      expect(await actions(p.chargeId)).toHaveLength(1)
      expect((await payments(p.tabId)).length).toBe((await row(p.chargeId)).state === 'approved' ? 1 : 0)
    }
  }, 60_000)

  it('decisão junto com o crédito deixa 1 pagamento', async () => {
    for (const decision of ['charged', 'not_charged'] as const) {
      for (let i = 0; i < 5; i++) {
        const p = await charge('lost')
        const [result] = await Promise.all([
          resolve(p.owner, p.chargeId, decision, REASON, EVIDENCE, 'uncertain'),
          getDb().execute(sql`select private.move_charge(${p.chargeId}, 'approved', 'screen')`),
        ])
        expect(['ok', 'stale']).toContain(result)
        expect(await payments(p.tabId)).toHaveLength(1)
        expect(await row(p.chargeId)).toMatchObject({ status: 'paid', state: 'approved' })
      }
    }
  }, 60_000)

  it('crédito depois de "cobrado" só confirma o pagamento que já existe', async () => {
    const p = await charge('lost')
    await resolve(p.owner, p.chargeId, 'charged')
    await getDb().execute(sql`select private.move_charge(${p.chargeId}, 'approved', 'screen')`)
    expect(await payments(p.tabId)).toHaveLength(1)
  })
})

describe('acompanhamento de 30 dias depois de "não cobrado"', () => {
  /** A consulta de todas as telas, sem esperar o intervalo. */
  const check = async (p: Place) => {
    await root`update public.online_charges set checked_at = null where establishment_id = ${p.id}`
    await reconcile({ establishmentId: p.id })
  }
  const decidedDaysAgo = (id: string, days: number) => root`update public.online_charges set
    state_at = now() - make_interval(days => ${days}), created_at = now() - make_interval(days => ${days}) where id = ${id}`

  it('crédito achado no 29º dia é registrado 1 vez', async () => {
    const p = await charge('lost')
    expect(await resolve(p.owner, p.chargeId, 'not_charged')).toBe('ok')
    await decidedDaysAgo(p.chargeId, 29)
    await check(p)
    await check(p)
    expect(await payments(p.tabId)).toEqual([{ amount_cents: 4000, charge_id: p.chargeId }])
    expect(await row(p.chargeId)).toMatchObject({ status: 'paid', state: 'approved' })
  })

  it('depois dos 30 dias a cobrança sai da consulta', async () => {
    const p = await charge('lost')
    await resolve(p.owner, p.chargeId, 'not_charged')
    await decidedDaysAgo(p.chargeId, 31)
    await check(p)
    expect(await payments(p.tabId)).toEqual([])
  })

  it('sem crédito, "não cobrado" continua assim, qualquer que seja a resposta', async () => {
    const p = await charge('pix')
    await cancelAttempt(p)
    expect(await resolve(p.owner, p.chargeId, 'not_charged')).toBe('ok')
    await check(p)
    mp.set(p.order, 'canceled', 'canceled')
    await check(p)
    expect(await row(p.chargeId)).toMatchObject({ status: 'ended', state: 'not_charged' })
  })
})

describe('conta conectada', () => {
  const other = { ...tokens, user_id: '10' }
  const account = async (est: string) => (await root`select mp_user_id from public.payment_accounts where establishment_id = ${est}`)[0]?.mp_user_id

  it('com cobrança não resolvida, mesmo vencida, não sai nem é trocada; a mesma conta reconecta', async () => {
    const p = await charge('pix', 24 * 60)
    expect(await removeAccount(p.owner, p.id)).toBe('pix_open')
    expect(await saveAccount(p.owner, p.id, other)).toBe('pix_open')
    expect(await account(p.id)).toBe('9')
    expect(await saveAccount(p.owner, p.id, tokens)).toBe('ok')
  })

  it('"não cobrado" em acompanhamento também segura a conta; depois dos 30 dias, libera', async () => {
    const p = await charge('lost')
    await resolve(p.owner, p.chargeId, 'not_charged')
    expect(await removeAccount(p.owner, p.id)).toBe('pix_open')
    expect(await saveAccount(p.owner, p.id, other)).toBe('pix_open')
    await root`update public.online_charges set state_at = now() - interval '31 days' where id = ${p.chargeId}`
    expect(await saveAccount(p.owner, p.id, other)).toBe('ok')
    expect(await removeAccount(p.owner, p.id)).toBe('ok')
  })

  it('sem conta conectada, só entra a que gerou a cobrança em aberto', async () => {
    const p = await charge('pix')
    await root`delete from public.payment_accounts where establishment_id = ${p.id}`
    expect(await saveAccount(p.owner, p.id, other)).toBe('pix_open')
    expect(await saveAccount(p.owner, p.id, tokens)).toBe('ok')
  })

  it('cobrança que nasce durante a troca fica com a conta que vai valer', async () => {
    const p = await place()
    let charging!: Promise<unknown>
    await root.begin(async (tx) => {
      await tx`update public.payment_accounts set mp_user_id = '10' where establishment_id = ${p.id}`
      charging = getDb().execute(sql`select private.start_charge(${p.hash}, 1, 'pix', null::uuid, null::integer)`).then((r) => r)
      // Tempo para a cobrança chegar à leitura da conta antes de a troca ser confirmada.
      await new Promise((resolve) => setTimeout(resolve, 300))
    })
    await charging
    const [created] = await root`select mp_user_id from public.online_charges where establishment_id = ${p.id}`
    expect(created.mp_user_id).toBe('10')
  })
})

describe('decisão pelo app', () => {
  const decide = async (user: string, p: { id: string; chargeId: string }, decision: Decision,
    more: { reason?: string; evidence?: string; seen?: string; est?: string } = {}) =>
    (await moneyAct(user, more.est ?? p.id, {
      kind: 'resolve', id: p.chargeId, decision, reason: more.reason ?? REASON, evidence: more.evidence ?? EVIDENCE,
      seen: more.seen ?? await seen(p.chargeId),
    })).result
  /** O que o Mercado Pago recebeu durante a ação. */
  const calls = async <T>(action: () => Promise<T>) => {
    const from = mp.requests.length
    const result = await action()
    return { result, sent: mp.requests.slice(from).map((r) => r.url.endsWith('/cancel') ? 'cancel' : r.method) }
  }
  /** Sem consulta recente, a decisão consulta de novo. */
  const stale6s = (id: string) => root`update public.online_charges set checked_at = null where id = ${id}`

  it('a prova vence a decisão: o crédito achado na consulta vale, e a resposta é `stale`', async () => {
    const p = await charge('lost')
    expect(await decide(p.owner, p, 'not_charged')).toBe('stale')
    expect(await row(p.chargeId)).toMatchObject({ status: 'paid', state: 'approved' })
    expect(await payments(p.tabId)).toHaveLength(1)
    expect(await actions(p.chargeId)).toEqual([])
  })

  it('consulta que falha não impede a decisão permitida, e a decisão só é gravada depois dela', async () => {
    const p = await charge('lost')
    mp.state.search = [{ status: 500 }]
    const { result, sent } = await calls(() => decide(p.owner, p, 'not_charged'))
    expect(result).toBe('ok')
    expect(sent).toEqual(['GET'])
    expect(await row(p.chargeId)).toMatchObject({ status: 'ended', state: 'not_charged' })
    const [{ after }] = await root`select (a.created_at > c.checked_at) as after from public.money_actions a
      join public.online_charges c on c.id = a.charge_id where a.charge_id = ${p.chargeId}`
    expect(after).toBe(true)
  })

  it('com o Mercado Pago demorando, nada é gravado antes de a consulta terminar', async () => {
    const p = await charge('lost')
    mp.state.search = [{ status: 500 }]
    mp.state.delay = 500
    const running = decide(p.owner, p, 'charged')
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(await actions(p.chargeId)).toEqual([])
    expect(await running).toBe('ok')
    mp.state.delay = 0
    expect(await actions(p.chargeId)).toHaveLength(1)
  })

  it('`in_review` mesmo com o Mercado Pago fora do ar', async () => {
    const p = await charge('review')
    await stale6s(p.chargeId)
    Object.assign(mp.state, { failOrders: true, search: [{ status: 500 }] })
    const real = process.env.MP_API_URL
    process.env.MP_API_URL = 'http://127.0.0.1:1'
    try {
      expect(await decide(p.owner, p, 'not_charged')).toBe('in_review')
    } finally {
      process.env.MP_API_URL = real
    }
    expect(await actions(p.chargeId)).toEqual([])
    expect(await row(p.chargeId)).toMatchObject({ status: 'pending', state: 'in_review' })
  })

  it('quem não pode decidir não provoca consulta nem cancelamento', async () => {
    const p = await charge('pix')
    const other = await place()
    const state = await seen(p.chargeId)
    const attempts: [string, Parameters<typeof decide>[3], string][] = [
      [await member(p.id, 'cashier'), {}, 'forbidden'],
      [await member(p.id, 'waiter'), {}, 'forbidden'],
      [other.owner, {}, 'forbidden'],
      [other.owner, { est: other.id }, 'forbidden'],
      [p.owner, { reason: 'curta' }, 'bad'],
      [p.owner, { evidence: 'CPF 123.456.789-09 confirmou' }, 'bad'],
      [p.owner, { seen: state === 'uncertain' ? 'waiting_pix' : 'uncertain' }, 'stale'],
    ]
    for (const [user, more, expected] of attempts) {
      const { result, sent } = await calls(() => decide(user, p, 'not_charged', more))
      expect(result).toBe(expected)
      expect(sent).toEqual([])
    }
    expect(mp.orders.at(-1)).toMatchObject({ status: 'action_required' })
  })

  it.each([
    ['campo a mais', { cents: 1 }], ['sem evidência', { evidence: undefined }], ['decisão desconhecida', { decision: 'talvez' }],
    ['estado desconhecido', { seen: 'approved' }],
  ])('corpo com %s é `bad`', async (_, change) => {
    const p = await place()
    const body = { kind: 'resolve', id: randomUUID(), decision: 'charged', reason: REASON, evidence: EVIDENCE, seen: 'uncertain', ...change }
    expect(await moneyAct(p.owner, p.id, body)).toEqual({ result: 'bad' })
  })

  it('Pix aberto: cancela a ordem antes; confirmado o cancelamento, vale a prova', async () => {
    const p = await charge('pix')
    const { result, sent } = await calls(() => decide(p.owner, p, 'not_charged'))
    expect(result).toBe('stale')
    expect(sent).toEqual(['GET', 'cancel'])
    expect(await row(p.chargeId)).toMatchObject({ status: 'ended', state: 'cancelled' })
    expect(await actions(p.chargeId)).toEqual([])
    const [log] = await root`select actor_id, reason, result from public.charge_cancels where charge_id = ${p.chargeId}`
    expect(log).toMatchObject({ actor_id: p.owner, reason: REASON, result: 'ok' })
  })

  it('Pix aberto: cancelamento sem confirmação fica registrado, e a decisão é aceita', async () => {
    const p = await charge('pix')
    mp.state.cancel = [{ status: 500 }]
    const { result, sent } = await calls(() => decide(p.manager, p, 'not_charged'))
    expect(result).toBe('ok')
    expect(sent).toEqual(['GET', 'cancel'])
    expect(await row(p.chargeId)).toMatchObject({ status: 'ended', state: 'not_charged' })
  })

  it('"cobrado" num Pix aberto não cancela a ordem', async () => {
    const p = await charge('pix')
    const { result, sent } = await calls(() => decide(p.owner, p, 'charged'))
    expect(result).toBe('ok')
    expect(sent).toEqual(['GET'])
  })

  it('a mensagem de conta presa não promete prazo', () => {
    expect(MESSAGES.pix_open).not.toMatch(/minuto|hora|\d/)
  })
})
