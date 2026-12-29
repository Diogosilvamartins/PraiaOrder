/**
 * Código de vínculo entre aparelhos (T49 da SPEC pagamentos-duplicados-mercado-pago: RF-46, RF-05, RF-24, RF-25,
 * RNF-05 e RNF-12).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import postgres from 'postgres'
import { NextRequest } from 'next/server'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/mesa/pagar/vinculo/route'
import { getDb } from '@/db/client'
import { hashToken, newToken } from '@/features/customer/session'
import { saveAccount } from '@/features/online-payment/account'
import { errorCode, identifyCustomer, member, newEstablishment, protectPayments, root } from './helpers'

const next = vi.hoisted(() => ({ cookie: '' }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => (next.cookie ? { value: next.cookie } : undefined) }) }))

const app = postgres(process.env.DATABASE_URL!, { max: 1 })
afterAll(async () => { await app.end() })

const tokens = { access_token: 'APP_USR-dono', refresh_token: 'TG-dono', user_id: '9', expires_in: 15_552_000, public_key: 'APP_USR-publica' }
const one = async <T = unknown>(query: ReturnType<typeof sql>) => (await getDb().execute(query))[0].r as T
const sha = (value: string) => createHash('sha256').update(value).digest('hex')

type Kind = 'pix' | 'card'
type Started = { id?: string; cents?: number; ready?: boolean; error?: string }
type Link = { id: string | null; state: 'none' | 'active' | 'used' | 'errors' | 'expired' | 'limit' }
type View = { charge: { code: string | null } | null; attempt: { cents: number } | null; otherPayment: boolean
  mine: { due: number } | null; items: unknown[]; link: Link | null }

const start = (hash: string, kind: Kind = 'pix', cents: number | null = null) =>
  one<Started>(sql`select private.start_charge(${hash}, 1, ${kind}, null, ${cents}::integer, null) as r`)
const sent = (id: string) => getDb().execute(sql`select private.charge_created(${id}, ${randomUUID()}, ${'codigo-pix'}, ${null})`)
const move = (id: string, state: string) => getDb().execute(sql`select private.move_charge(${id}, ${state}, 'screen')`)
const view = (hash: string) => one<View>(sql`select private.customer_tab(${hash}) as r`)

const newCode = () => ({ id: randomBytes(5).toString('hex'), secret: randomBytes(16).toString('hex') })
type Code = ReturnType<typeof newCode>
const generate = async (hash: string, code: Code = newCode()) => {
  const answer = await one<{ result: string; until?: string }>(sql`select private.new_intent_code(${hash}, ${code.id}, ${sha(code.secret)}) as r`)
  return { ...code, ...answer }
}
const present = (hash: string, code: Code, secret = code.secret) =>
  one<string>(sql`select private.use_intent_code(${hash}, ${code.id}, ${sha(secret)}) as r`)
const wrong = (hash: string, code: Code) => present(hash, code, 'errada')

/** Comanda de R$ 40,00 numa mesa, com conta conectada. */
async function place(level: 'online' | 'completa' | null = 'online') {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = 0 where id = ${id}`
  const owner = await member(id, 'owner')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const newSpot = async (label: string) => (await root`insert into public.spots (establishment_id, sector_id, kind, label)
    values (${id}, ${sector.id}, 'table', ${label}) returning qr_token`)[0].qr_token as string
  const qr = await newSpot('1')
  expect(await saveAccount(owner, id, tokens)).toBe('ok')
  if (level) await protectPayments(id, level)
  const join = async (token = qr) => {
    const hash = randomUUID()
    await getDb().execute(sql`select private.open_customer_session(${token}, ${hash}, ${null})`)
    await identifyCustomer(hash)
    return hash
  }
  const order = async (hash: string) => (await getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid,
    ${JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])}::jsonb, '') as r`))[0].r
  const hash = await join()
  await order(hash)
  const [{ id: tabId }] = await root`select id from public.tabs where establishment_id = ${id}`
  /** Outra mesa do mesmo estabelecimento, com comanda própria. */
  const otherTable = async () => {
    const guest = await join(await newSpot('2'))
    await order(guest)
    return guest
  }
  const codes = async () => Array.from(await root`select * from private.intent_codes where tab_id = ${tabId} order by created_at, id`)
  const links = async () => (await root`select count(*)::int as n from public.payment_intent_sessions where tab_id = ${tabId}`)[0].n as number
  const open = async () => Array.from(await root`select id, session_id from public.online_charges
    where tab_id = ${tabId} and status in ('creating', 'pending')`)
  const tries = async (session: string) => (await root`select count(*)::int as n from private.intent_code_tries t
    join public.customer_sessions c on c.id = t.session_id where c.token_hash = ${session}`)[0].n as number
  /** Faz o tempo das tentativas passar. */
  const forget = (minutes: number) => root`update private.intent_code_tries t set tried_at = t.tried_at - make_interval(mins => ${minutes})
    from public.customer_sessions c where c.id = t.session_id and c.establishment_id = ${id}`
  return { id, owner, hash, join, order, otherTable, tabId: tabId as string, codes, links, open, tries, forget }
}

/** Comanda com um pagamento sem resultado, que é o que se continua em outro aparelho. */
async function paying(level: 'online' | 'completa' = 'online', kind: Kind = 'pix', cents = 4000) {
  const p = await place(level)
  const { id } = await start(p.hash, kind, cents)
  await sent(id!)
  return { ...p, charge: id! }
}

describe.each(['online', 'completa'] as const)('vínculo no nível %s', (level) => {
  it('o outro aparelho passa a ver só a parcela, e não cobra de novo', async () => {
    const p = await paying(level, 'pix', 2000)
    const other = await p.join()
    await p.order(other)
    expect(await view(other)).toMatchObject({ attempt: null, charge: null, otherPayment: true, link: null })
    const code = await generate(p.hash)
    expect(code).toMatchObject({ result: 'ok', until: expect.stringMatching(/^\d\d:\d\d$/) })
    expect((await view(p.hash)).link).toEqual({ id: code.id, state: 'active' })
    expect(await present(other, code)).toBe('ok')

    const seen = await view(other)
    expect(seen).toMatchObject({ pixExpiresAt: expect.any(Number) })
    expect(seen).toMatchObject({ attempt: { cents: 2000 }, charge: { code: 'codigo-pix' }, otherPayment: false, link: null })
    // Os itens e a parte continuam sendo os do próprio aparelho.
    expect(seen.items).toHaveLength(1)
    expect((await view(p.hash)).link).toEqual({ id: code.id, state: 'used' })
    expect(await start(other, 'pix', 2000)).toMatchObject({ id: p.charge, ready: true })
    expect(await start(other, 'card', 2000)).toEqual({ error: 'waiting' })
    expect(await start(other, 'pix', 1000)).toEqual({ error: 'waiting' })
    expect(await p.open()).toHaveLength(1)
  })
})

describe('respostas da apresentação (RF-46)', () => {
  it('código errado, vencido, usado, invalidado, desconhecido e de outra comanda têm a mesma resposta', async () => {
    const p = await paying()
    const other = await p.join()
    const table = await p.otherTable()
    const foreign = await paying()

    const first = await generate(p.hash)
    expect(await wrong(other, first)).toBe('invalid')
    expect(await present(table, first)).toBe('invalid')
    expect(await present(foreign.hash, first)).toBe('invalid')
    expect(await present(other, newCode())).toBe('invalid')

    const second = await generate(p.hash)
    expect(await present(other, first)).toBe('invalid')
    await root`update private.intent_codes set expires_at = clock_timestamp() - interval '1 second' where id = ${second.id}`
    expect(await present(other, second)).toBe('invalid')
    expect((await view(p.hash)).link).toEqual({ id: second.id, state: 'expired' })

    const third = await generate(p.hash)
    expect(await present(other, third)).toBe('ok')
    expect(await present(await p.join(), third)).toBe('invalid')
    // Só a parte errada de um código em vigor conta nele.
    expect((await p.codes()).map((c) => c.errors)).toEqual([1, 0, 0])
    expect(await p.links()).toBe(2)
  })

  it('o banco guarda só o hash, e o prazo de 10 min é do relógio do banco', async () => {
    const p = await paying()
    const code = await generate(p.hash)
    const [row] = await p.codes()
    expect(row.secret_hash).toBe(sha(code.secret))
    expect(JSON.stringify(row)).not.toContain(code.secret)
    const [{ seconds }] = await root`select extract(epoch from expires_at - created_at)::int as seconds
      from private.intent_codes where id = ${code.id}`
    expect(Math.abs(seconds - 600)).toBeLessThanOrEqual(1)
  })

  it('só a sessão que criou a parcela gera, e só com cobrança sem resultado', async () => {
    const p = await place()
    expect((await generate(p.hash)).result).toBe('invalid')
    const { id } = await start(p.hash, 'card', 4000)
    const other = await p.join()
    expect((await generate(other)).result).toBe('invalid')
    const code = await generate(p.hash)
    expect(code.result).toBe('ok')
    expect(await present(other, code)).toBe('ok')
    expect((await generate(other)).result).toBe('invalid')
    await move(id!, 'refused')
    expect((await generate(p.hash)).result).toBe('invalid')
    expect((await view(p.hash)).link).toBeNull()
  })

  it('com a proteção desligada, não há código nem vínculo', async () => {
    const off = await place(null)
    await sent((await start(off.hash)).id!)
    expect((await generate(off.hash)).result).toBe('invalid')
    expect((await view(off.hash)).link).toBeNull()

    const p = await paying()
    const code = await generate(p.hash)
    await root`delete from public.payment_protection where establishment_id = ${p.id}`
    expect(await present(await p.join(), code)).toBe('invalid')
    expect(await p.links()).toBe(1)
  })

  it('sessão que acabou responde session', async () => {
    const p = await paying()
    const code = await generate(p.hash)
    const other = await p.join()
    await root`update public.customer_sessions set expires_at = now() where token_hash = ${other}`
    expect(await present(other, code)).toBe('session')
    expect((await generate(randomUUID())).result).toBe('session')
  })

  it('o vínculo não permite cancelar o pedido de quem criou a parcela', async () => {
    const p = await paying()
    const other = await p.join()
    expect(await present(other, await generate(p.hash))).toBe('ok')
    const [order] = await root`select id from public.orders where tab_id = ${p.tabId}`
    expect(await one(sql`select private.ask_cancel(${other}, ${order.id}, 'mistake') as r`)).toBe('session')
  })

  it('falha no vínculo é contida: fica só a contagem da tentativa', async () => {
    const p = await paying()
    const code = await generate(p.hash)
    const other = await p.join()
    await root.unsafe(`create function public.tmp_link_fail() returns trigger language plpgsql as $$ begin raise 'falha de teste'; end $$`)
    try {
      await root.unsafe(`create trigger tmp_link_fail before insert on public.payment_intent_sessions
        for each row when (new.tab_id = '${p.tabId}') execute function public.tmp_link_fail()`)
      expect(await present(other, code)).toBe('invalid')
    } finally {
      await root.unsafe('drop function public.tmp_link_fail() cascade')
    }
    expect(await p.tries(other)).toBe(1)
    expect(await p.links()).toBe(1)
    expect((await p.codes())[0]).toMatchObject({ used_at: null, errors: 0 })
    expect(await present(other, code)).toBe('ok')
  })
})

describe('limites (RF-46)', () => {
  it('10 erros simultâneos contam 5 e invalidam o código', async () => {
    const p = await paying()
    const code = await generate(p.hash)
    const guests: string[] = []
    for (let i = 0; i < 11; i++) guests.push(await p.join())
    const answers = await Promise.all(guests.slice(0, 10).map((g) => wrong(g, code)))
    expect(answers).toEqual(Array(10).fill('invalid'))
    const [row] = await p.codes()
    expect(row.errors).toBe(5)
    expect(row.invalidated_at).not.toBeNull()
    expect(await present(guests[10], code)).toBe('invalid')
    expect(await p.links()).toBe(1)
    expect((await view(p.hash)).link).toEqual({ id: code.id, state: 'errors' })
    // Outro código começa do zero.
    expect(await present(guests[10], await generate(p.hash))).toBe('ok')
  })

  it('o acerto que disputa com a 5ª falha vincula ou recebe invalid, nunca as duas coisas', async () => {
    const p = await paying()
    const [a, b] = [await p.join(), await p.join()]
    for (let round = 0; round < 20; round++) {
      await root`delete from public.payment_intent_sessions where tab_id = ${p.tabId}
        and session_id in (select id from public.customer_sessions where token_hash in (${a}, ${b}))`
      await p.forget(11)
      const code = await generate(p.hash)
      await root`update private.intent_codes set errors = 4 where id = ${code.id}`
      const [right, miss] = await Promise.all([present(a, code), wrong(b, code)])
      const row = (await p.codes()).find((c) => c.id === code.id)!
      expect(miss).toBe('invalid')
      if (right === 'ok') expect([row.errors, row.used_at === null, await p.links()]).toEqual([4, false, 2])
      else expect([right, row.errors, row.used_at, await p.links()]).toEqual(['invalid', 5, null, 1])
    }
  })

  it('duas apresentações simultâneas do código certo vinculam só uma, em 100 repetições', async () => {
    const p = await paying()
    const [a, b] = [await p.join(), await p.join()]
    for (let round = 0; round < 100; round++) {
      await root`delete from public.payment_intent_sessions where tab_id = ${p.tabId}
        and session_id in (select id from public.customer_sessions where token_hash in (${a}, ${b}))`
      await p.forget(11)
      const code = await generate(p.hash)
      const answers = await Promise.all([present(a, code), present(b, code)])
      expect(answers.sort(), `repetição ${round}`).toEqual(['invalid', 'ok'])
      expect(await p.links()).toBe(2)
    }
  }, 120_000)

  it('a 11ª tentativa da mesma sessão em 10 min responde too_many, mesmo simultâneas', async () => {
    const p = await paying()
    const code = await generate(p.hash)
    const other = await p.join()
    const answers = await Promise.all(Array.from({ length: 11 }, () => present(other, newCode())))
    expect(answers.filter((r) => r === 'invalid')).toHaveLength(10)
    expect(answers.filter((r) => r === 'too_many')).toHaveLength(1)
    // Nem o código certo passa, e a recusa não conta como tentativa.
    expect(await present(other, code)).toBe('too_many')
    expect(await p.tries(other)).toBe(10)
    await p.forget(11)
    expect(await present(other, code)).toBe('ok')
  })

  it('15 erros da parcela, somando os códigos, invalidam o em vigor e barram a geração', async () => {
    const p = await paying()
    const guests = [await p.join(), await p.join(), await p.join()]
    let last: Code = newCode()
    let count = 0
    for (const errors of [4, 4, 4, 3]) {
      last = await generate(p.hash)
      for (let i = 0; i < errors; i++) expect(await wrong(guests[count++ % 3], last)).toBe('invalid')
    }
    const row = (await p.codes()).find((c) => c.id === last.id)!
    expect(row.errors).toBe(3)
    expect(row.invalidated_at).not.toBeNull()
    const fresh = await p.join()
    expect(await present(fresh, last)).toBe('invalid')
    expect((await generate(p.hash)).result).toBe('too_many')
    expect((await view(p.hash)).link).toEqual({ id: last.id, state: 'limit' })
    await p.forget(11)
    expect((await generate(p.hash)).result).toBe('ok')
  })

  it('duas gerações simultâneas deixam um só código em vigor', async () => {
    const p = await paying()
    const [a, b] = await Promise.all([generate(p.hash), generate(p.hash)])
    expect([a.result, b.result]).toEqual(['ok', 'ok'])
    const live = (await p.codes()).filter((c) => c.invalidated_at === null)
    expect(live).toHaveLength(1)
    const other = await p.join()
    const [old, current] = live[0].id === a.id ? [b, a] : [a, b]
    expect(await present(other, old)).toBe('invalid')
    expect(await present(other, current)).toBe('ok')
  })
})

describe('duas sessões vinculadas (RF-05)', () => {
  it.each(['pix', 'card', 'misturados'] as const)('10 pedidos simultâneos (%s) deixam 1 cobrança não resolvida', async (mix) => {
    const p = await paying('online', 'card', 4000)
    const other = await p.join()
    expect(await present(other, await generate(p.hash))).toBe('ok')
    await move(p.charge, 'refused')
    const answers = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      start(i % 2 ? other : p.hash, mix === 'misturados' ? (i % 3 ? 'pix' : 'card') : mix, 4000)))
    expect(answers.filter((r) => r.id && !r.ready)).toHaveLength(1)
    expect(await p.open()).toHaveLength(1)
  })
})

describe('isolamento e permissões (RF-24, RNF-05)', () => {
  it('código de outro estabelecimento não vincula nem mexe nos erros dele', async () => {
    const p = await paying()
    const foreign = await paying()
    const code = await generate(p.hash)
    expect(await present(foreign.hash, code)).toBe('invalid')
    expect(await wrong(foreign.hash, code)).toBe('invalid')
    expect((await p.codes())[0]).toMatchObject({ errors: 0, used_at: null, invalidated_at: null })
    expect(await foreign.links()).toBe(1)
    expect((await view(foreign.hash)).attempt).not.toBeNull()
    expect(await p.links()).toBe(1)
  })

  it('a aplicação não lê as tabelas nem chama as funções internas', async () => {
    for (const query of [
      'select * from private.intent_codes', 'select * from private.intent_code_tries',
      'select * from private.link_limits()', `select private.link_status('${randomUUID()}', '${randomUUID()}')`,
    ]) expect(await errorCode(app.unsafe(query)), query).toBe('42501')
    for (const fn of ['new_intent_code', 'use_intent_code']) {
      const [r] = await root`select has_function_privilege('app_server', ${`private.${fn}(text, text, text)`}, 'execute') as app,
        has_function_privilege('app_user', ${`private.${fn}(text, text, text)`}, 'execute') as staff`
      expect({ ...r }, fn).toEqual({ app: true, staff: false })
    }
  })
})

describe('rota POST /mesa/pagar/vinculo (CT-08)', () => {
  const call = async (cookie: string, body: unknown, headers: Record<string, string> = {}) => {
    next.cookie = cookie
    const response = await POST(new NextRequest('http://localhost:3000/mesa/pagar/vinculo', {
      method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { origin: 'http://localhost:3000', host: 'localhost:3000', 'content-type': 'application/json', ...headers },
    }))
    return { status: response.status, cache: response.headers.get('cache-control'), body: response.status === 200 ? await response.json() : null }
  }
  /** Comanda paga por um aparelho com cookie de verdade: a rota recebe o token e o banco, o hash. */
  async function device() {
    const p = await place()
    const join = async () => {
      const token = newToken()
      const [{ qr_token: qr }] = await root`select qr_token from public.spots where establishment_id = ${p.id} and label = '1'`
      await getDb().execute(sql`select private.open_customer_session(${qr}, ${hashToken(token)}, ${null})`)
      await identifyCustomer(hashToken(token))
      return token
    }
    const owner = await join()
    await sent((await start(hashToken(owner), 'pix', 4000)).id!)
    return { ...p, owner, guest: await join(), joinDevice: join }
  }

  it('gera identificador e 128 bits, guarda só o hash e liga o outro aparelho', async () => {
    const p = await device()
    const made = await call(p.owner, {})
    expect(made).toMatchObject({ status: 200, cache: 'no-store', body: { result: 'ok', until: expect.stringMatching(/^\d\d:\d\d$/) } })
    // 8 caracteres do identificador e 26 da parte secreta (130 bits de espaço para os 128 sorteados).
    expect(made.body.code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){8}[0-9A-HJKMNP-TV-Z]{2}$/)
    const plain = made.body.code.replaceAll('-', '')
    const [row] = await p.codes()
    expect(row.id).toBe(plain.slice(0, 8))
    expect(JSON.stringify(row)).not.toContain(plain.slice(8))
    expect(row.secret_hash).toBe(sha(plain.slice(8)))
    // Digitado em minúsculas, com espaços, e trocando 0 por O e 1 por L.
    const typed = ` ${made.body.code.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l')} `
    expect((await call(p.guest, { code: typed })).body).toEqual({ result: 'ok' })
    expect(await p.links()).toBe(2)
    expect((await call(p.guest, { code: made.body.code })).body).toEqual({ result: 'invalid' })
  })

  it('recusa outra origem e outro tipo de conteúdo', async () => {
    const p = await device()
    expect((await call(p.owner, {}, { origin: 'http://outro.example' })).status).toBe(403)
    expect((await call(p.owner, {}, { 'content-type': 'text/plain' })).status).toBe(403)
    expect(await p.codes()).toEqual([])
  })

  it('sem sessão responde session', async () => {
    expect((await call('', {})).body).toEqual({ result: 'session' })
    expect((await call(newToken(), {})).body).toEqual({ result: 'session' })
    expect((await call(newToken(), { code: 'A'.repeat(34) })).body).toEqual({ result: 'session' })
  })

  it.each([
    ['sem JSON', 'x'], ['nulo', 'null'], ['campo desconhecido', { codigo: 'x' }], ['tipo errado', { code: 1 }],
    ['código curto', { code: 'ABC' }], ['código com letra fora do alfabeto', { code: 'U'.repeat(34) }], ['grande demais', { code: 'A'.repeat(2_000) }],
  ])('corpo inválido (%s) responde invalid sem gerar nada', async (_name, body) => {
    const p = await device()
    expect((await call(p.owner, body)).body).toEqual({ result: 'invalid' })
    expect(await p.codes()).toEqual([])
  })

  it('no limite da sessão, too_many; no da parcela, invalid para quem apresenta e too_many para quem gera', async () => {
    const p = await device()
    const { body: made } = await call(p.owner, {})
    for (let i = 0; i < 10; i++) expect((await call(p.guest, { code: 'A'.repeat(34) })).body).toEqual({ result: 'invalid' })
    expect((await call(p.guest, { code: made.code })).body).toEqual({ result: 'too_many' })
    await root`insert into private.intent_code_tries (session_id, intent_id)
      select i.session_id, i.id from public.payment_intents i cross join generate_series(1, 15) where i.tab_id = ${p.tabId}`
    expect((await call(await p.joinDevice(), { code: made.code.slice(0, -1) + (made.code.endsWith('A') ? 'B' : 'A') })).body)
      .toEqual({ result: 'invalid' })
    expect((await call(p.owner, {})).body).toEqual({ result: 'too_many' })
  })

  it('a falha do banco não leva o código ao log', async () => {
    const p = await device()
    const { body: made } = await call(p.owner, {})
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await root`revoke execute on function private.use_intent_code(text, text, text) from app_server`
    try {
      expect((await call(p.guest, { code: made.code })).status).toBe(500)
    } finally {
      await root`grant execute on function private.use_intent_code(text, text, text) to app_server`
    }
    const text = JSON.stringify(logged.mock.calls)
    logged.mockRestore()
    expect(text).toContain('42501')
    for (const secret of [made.code, made.code.replaceAll('-', '').slice(8), sha(made.code.replaceAll('-', '').slice(8)), p.guest, hashToken(p.guest)]) {
      expect(text).not.toContain(secret)
    }
  })
})
