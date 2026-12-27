/**
 * Cálculo único dos valores da comanda e chave de proteção (T11: RF-01, RF-07, RF-24, RF-41, RNF-05).
 * Nenhuma função atual usa nenhum dos dois; aqui eles são chamados direto, com o administrador do banco de teste.
 */
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, describe, expect, it } from 'vitest'
import { errorCode, member, newEstablishment, protectPayments, root } from './helpers'

const app = postgres(process.env.DATABASE_URL!, { max: 1 })
afterAll(async () => { await app.end() })

const ZEROS = { refunded: 0, refund_due: 0, pending: 0, loss: 0, courtesy: 0 }

const money = async (tab: string) => ({ ...(await root`select * from private.tab_money(${tab})`)[0] })
const isProtected = async (est: string) => (await root`select private.protected(${est}) as r`)[0].r as boolean

/** Comanda aberta com um pedido de `total` centavos, sem taxa de serviço. */
async function openTab(total = 4000) {
  const est = await newEstablishment()
  await root`update public.establishments set service_percent = 0 where id = ${est}`
  const [category] = await root`insert into public.categories (establishment_id, name) values (${est}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${est}, ${category.id}, 'Isca', ${total}) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${est}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${est}, ${sector.id}, 'table', '1') returning id, qr_token`
  const session = async () => {
    const hash = randomUUID()
    await root`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`
    await root`select private.identify_customer(${hash}, 'Ana', '5573999990000')`
    const [{ id }] = await root`select id from public.customer_sessions where token_hash = ${hash}`
    return { hash, id: id as string }
  }
  const first = await session()
  await root`select private.place_order(${first.hash}, ${randomUUID()}::uuid,
    ${JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])}::text::jsonb, '')`
  const [{ id: tab }] = await root`select id from public.tabs where establishment_id = ${est} and status = 'open'`

  /** Cobrança gravada direto, com a idade e a situação pedidas. */
  const charge = async (cents: number, { age = '0', status = 'pending', state = 'uncertain' as string | null, sessionId = first.id } = {}) => {
    await root`insert into public.online_charges (establishment_id, tab_id, session_id, amount_cents, kind, status, state, state_at, created_at)
      values (${est}, ${tab}, ${sessionId}, ${cents}, 'pix', ${status}, ${state}, now() - ${age}::interval, now() - ${age}::interval)`
  }
  const cashier = await member(est, 'cashier')
  const pay = async (cents: number, voided = false) => {
    await root`insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by, voided_at)
      values (${est}, ${tab}, 'cash', ${cents}, ${randomUUID()}, ${cashier}, ${voided ? new Date() : null})`
  }
  return { est, tab: tab as string, session, charge, pay }
}

describe('private.tab_money', () => {
  it('comanda sem pagamento nem cobrança: tudo disponível', async () => {
    const t = await openTab()
    expect(await money(t.tab)).toEqual({ total: 4000, paid: 0, reserved: 0, available: 4000, excess: 0, ...ZEROS })
  })

  it('soma cobranças não resolvidas de 11 min e de 24 h (RF-01)', async () => {
    const t = await openTab()
    await t.charge(1000, { age: '11 minutes' })
    await t.charge(500, { age: '24 hours', status: 'creating', state: 'creating' })
    expect(await money(t.tab)).toMatchObject({ reserved: 1500, available: 2500 })
  })

  it('soma as cobranças de qualquer sessão', async () => {
    const t = await openTab()
    const other = await t.session()
    await t.charge(1000)
    await t.charge(700, { state: 'waiting_pix', sessionId: other.id })
    expect(await money(t.tab)).toMatchObject({ reserved: 1700, available: 2300 })
  })

  it('cobrança encerrada não reserva; a paga conta só como pagamento', async () => {
    const t = await openTab()
    await t.charge(1000, { status: 'ended', state: 'refused' })
    await t.charge(600, { status: 'ended', state: null })
    await t.charge(1500, { status: 'paid', state: 'approved' })
    await t.pay(1500)
    expect(await money(t.tab)).toMatchObject({ paid: 1500, reserved: 0, available: 2500 })
  })

  it('outra pessoa ainda tem o que não está reservado (RF-07)', async () => {
    const t = await openTab()
    await t.charge(2000)
    await t.pay(500)
    expect(await money(t.tab)).toMatchObject({ paid: 500, reserved: 2000, available: 1500 })
  })

  it('pagamento anulado não conta', async () => {
    const t = await openTab()
    await t.pay(1000, true)
    expect(await money(t.tab)).toMatchObject({ paid: 0, available: 4000 })
  })

  it('o disponível nunca é negativo, e o pago acima do total vira excedente', async () => {
    const t = await openTab()
    await t.charge(3000)
    await t.charge(3000)
    expect(await money(t.tab)).toMatchObject({ reserved: 6000, available: 0, excess: 0 })
    await t.pay(4500)
    expect(await money(t.tab)).toMatchObject({ paid: 4500, available: 0, excess: 500 })
  })

  it('não soma cobrança nem pagamento de outro estabelecimento (RF-24)', async () => {
    const mine = await openTab()
    const theirs = await openTab()
    await theirs.charge(1000)
    await theirs.pay(500)
    expect(await money(mine.tab)).toMatchObject({ paid: 0, reserved: 0, available: 4000 })
  })

  it('comanda inexistente não devolve linha', async () => {
    expect(Array.from(await root`select * from private.tab_money(${randomUUID()})`)).toEqual([])
  })
})

describe('chave de proteção', () => {
  it('estabelecimento novo nasce desligado (RF-41)', async () => {
    const est = await newEstablishment()
    expect(await isProtected(est)).toBe(false)
    expect(await root`select 1 from public.payment_protection where establishment_id = ${est}`).toHaveLength(0)
  })

  it.each(['online', 'completa'] as const)('no nível %s, só o estabelecimento escolhido fica protegido', async (level) => {
    const [on, off] = [await newEstablishment(), await newEstablishment()]
    await protectPayments(on, level)
    expect([await isProtected(on), await isProtected(off)]).toEqual([true, false])
    expect((await root`select level from public.payment_protection where establishment_id = ${on}`)[0].level).toBe(level)
  })

  it('mudar o nível troca a linha, sem criar outra', async () => {
    const est = await newEstablishment()
    await protectPayments(est, 'online')
    await protectPayments(est, 'completa')
    expect(Array.from(await root`select level from public.payment_protection where establishment_id = ${est}`))
      .toEqual([{ level: 'completa' }])
  })

  it('só aceita os níveis conhecidos', async () => {
    const est = await newEstablishment()
    expect(await errorCode(root`insert into public.payment_protection (establishment_id, level) values (${est}, 'desligada')`)).toBe('23514')
  })
})

describe('a aplicação não alcança o cálculo nem a chave (RNF-05)', () => {
  it.each(['private.tab_money(uuid)', 'private.protected(uuid)'])('%s não é executável pela aplicação', async (fn) => {
    for (const role of ['app_server', 'app_user']) {
      const [r] = await root`select has_function_privilege(${role}, ${fn}, 'execute') as can`
      expect([role, r.can]).toEqual([role, false])
    }
  })

  it('nem a conexão da aplicação nem o dono do estabelecimento leem ou ligam a chave', async () => {
    const est = await newEstablishment()
    const owner = await member(est, 'owner')
    expect(await errorCode(app`select * from public.payment_protection`)).toBe('42501')
    for (const query of [`select * from public.payment_protection`,
      `insert into public.payment_protection (establishment_id, level) values ('${est}', 'online')`]) {
      expect(await errorCode(app.begin(async (tx) => {
        await tx.unsafe('set local role app_user')
        await tx`select set_config('request.jwt.claim.sub', ${owner}, true)`
        await tx.unsafe(query)
      }))).toBe('42501')
    }
    expect(await isProtected(est)).toBe(false)
  })
})
