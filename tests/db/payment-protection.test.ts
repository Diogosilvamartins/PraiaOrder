/**
 * Mudança do nível de proteção contra cobrança duplicada (T37 e T57; RF-41, RF-38, RF-24, RNF-05, RNF-13 e RNF-14 da SPEC
 * pagamentos-duplicados-mercado-pago).
 */
import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '@/db/client'
import { saveAccount } from '@/features/online-payment/account'
import { asUser, errorCode, identifyCustomer, member, newEstablishment, newUser, platformAdmin, protectPayments, root } from './helpers'

const DENIED = '42501'
const BOTH = ['published', 'inventory']
const FULL = ['published', 'over_reserved']

/** O agendador é global: cada teste define quando ele concluiu pela última vez. */
async function scheduler(minutesAgo: number | null, result: 'ok' | 'failed' = 'ok') {
  await root`update private.reconcile_runs set finished_at = now() - interval '10 days' where finished_at > now() - interval '10 days'`
  if (minutesAgo === null) return
  await root`insert into private.reconcile_runs (started_at, finished_at, result)
    values (now() - make_interval(mins => ${minutesAgo + 1}), now() - make_interval(mins => ${minutesAgo}), ${result})`
}

beforeEach(() => scheduler(1))

const setLevel = async (user: string, est: string, level: string, confirmations: string[] = BOTH) => {
  const [row] = await asUser(user, sql`select public.set_payment_level(${est}, ${level}, ${JSON.stringify(confirmations)}::jsonb) as missing`)
  return row.missing as string[]
}

type Status = {
  level: string | null; next: string | null; missing: string[]; confirm: string[]; overReserved: number
  unadopted: number; schedulerOk: boolean
  lastRun: { startedAt: string; finishedAt: string | null; result: string | null } | null
}
const status = async (user: string, est: string | null) => {
  const [row] = await asUser(user, sql`select public.payment_level_status(${est}) as status`)
  return row.status as Status
}

const levelOf = async (est: string) =>
  (await root`select level from public.payment_protection where establishment_id = ${est}`)[0]?.level ?? 'desligada'

const changes = async (est: string) => Array.from(await root`select actor_id, details from public.audit_log
  where establishment_id = ${est} and action = 'payment.level_changed' order by id`)

/** Mesa com um pedido de R$ 40,00, sem taxa de serviço, conta conectada e um cliente identificado. */
async function place() {
  const id = await newEstablishment()
  await root`update public.establishments set service_percent = 0 where id = ${id}`
  const owner = await member(id, 'owner')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${id}, ${category.id}, 'Isca', 4000) returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${id}, ${sector.id}, 'table', '1') returning qr_token`
  expect(await saveAccount(owner, id, { access_token: 'APP_USR-dono', refresh_token: 'TG-dono', user_id: '9', expires_in: 15_552_000, public_key: 'APP_USR-publica' })).toBe('ok')
  const person = async () => {
    const hash = randomUUID()
    await getDb().execute(sql`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`)
    await identifyCustomer(hash)
    return hash
  }
  const hash = await person()
  const items = JSON.stringify([{ productId: product.id, quantity: 1, optionIds: [] }])
  await getDb().execute(sql`select private.place_order(${hash}, ${randomUUID()}::uuid, ${items}::jsonb, '')`)
  return { id, owner, hash, person }
}

type Started = { id?: string; error?: string }
const charge = async (hash: string, cents: number) => {
  const [row] = await getDb().execute(sql`select private.start_charge(${hash}, ${1}, 'pix', ${null}, ${cents}) as r`)
  return row.r as Started
}

describe('permissão', () => {
  it('só o admin da plataforma lê e muda o nível', async () => {
    const est = await newEstablishment()
    const others = [await member(est, 'owner'), await member(est, 'manager'), await member(est, 'waiter'),
      await member(est, 'cashier'), await member(est, 'courier'), await newUser()]
    for (const user of others) {
      expect(await errorCode(status(user, est))).toBe(DENIED)
      expect(await errorCode(status(user, null))).toBe(DENIED)
      expect(await errorCode(setLevel(user, est, 'online'))).toBe(DENIED)
      expect(await errorCode(setLevel(user, est, 'desligada'))).toBe(DENIED)
    }
    expect(await levelOf(est)).toBe('desligada')
    expect(await changes(est)).toEqual([])
  })

  it('o papel da aplicação continua sem gravar na tabela', async () => {
    const est = await newEstablishment()
    const boss = await platformAdmin()
    expect(await errorCode(asUser(boss, sql`insert into public.payment_protection (establishment_id, level) values (${est}, 'online')`))).toBe(DENIED)
  })
})

describe('subir para online', () => {
  it('confere o agendador e o legado, exige as confirmações e grava na auditoria', async () => {
    const boss = await platformAdmin()
    const p = await place()
    expect(await status(boss, p.id)).toMatchObject({ level: 'desligada', next: 'online', missing: [], unadopted: 0, schedulerOk: true,
      lastRun: { result: 'ok' } })
    expect(await setLevel(boss, p.id, 'online')).toEqual([])
    expect(await levelOf(p.id)).toBe('online')
    expect(await changes(p.id)).toEqual([{ actor_id: boss, details: { from: 'desligada', to: 'online', confirmations: BOTH } }])
    expect(await status(boss, p.id)).toMatchObject({ level: 'online', next: 'completa', missing: [], confirm: FULL, overReserved: 0 })
  })

  it.each([
    ['nunca concluiu', null, 'ok'],
    ['concluiu há mais de 45 min', 46, 'ok'],
    ['só falhou dentro do limite', 1, 'failed'],
  ] as const)('recusa quando o agendador %s', async (_, minutes, result) => {
    const boss = await platformAdmin()
    const est = await newEstablishment()
    await scheduler(minutes, result)
    expect(await status(boss, est)).toMatchObject({ missing: ['scheduler'], schedulerOk: false })
    expect(await setLevel(boss, est, 'online')).toEqual(['scheduler'])
    expect(await levelOf(est)).toBe('desligada')
    expect(await changes(est)).toEqual([])
  })

  it('aceita uma execução concluída há 44 min', async () => {
    const boss = await platformAdmin()
    const est = await newEstablishment()
    await scheduler(44)
    expect(await setLevel(boss, est, 'online')).toEqual([])
  })

  it('recusa com cobrança não resolvida sem parcela, só no estabelecimento que a tem', async () => {
    const boss = await platformAdmin()
    const p = await place()
    const clean = await place()
    const [{ id: tab }] = await root`select id from public.tabs where establishment_id = ${p.id}`
    const [old] = await root`insert into public.online_charges (establishment_id, tab_id, amount_cents, kind, status, mp_user_id)
      values (${p.id}, ${tab}, 1000, 'pix', 'pending', '9') returning id`
    expect(await status(boss, p.id)).toMatchObject({ missing: ['legacy'], unadopted: 1 })
    expect(await setLevel(boss, p.id, 'online')).toEqual(['legacy'])
    expect(await setLevel(boss, clean.id, 'online')).toEqual([])
    // Encerrada não impede: não reserva valor.
    await root`update public.online_charges set status = 'ended' where id = ${old.id}`
    expect(await setLevel(boss, p.id, 'online')).toEqual([])
  })

  it('cita pelo nome cada confirmação que falta, junto das condições do banco', async () => {
    const boss = await platformAdmin()
    const est = await newEstablishment()
    expect(await setLevel(boss, est, 'online', ['inventory'])).toEqual(['confirm_published'])
    expect(await setLevel(boss, est, 'online', ['published'])).toEqual(['confirm_inventory'])
    await scheduler(null)
    expect(await setLevel(boss, est, 'online', [])).toEqual(['scheduler', 'confirm_published', 'confirm_inventory'])
    expect(await levelOf(est)).toBe('desligada')
  })
})

describe('limites', () => {
  it('recusa nível e estabelecimento que não existem', async () => {
    const boss = await platformAdmin()
    const est = await newEstablishment()
    expect(await setLevel(boss, est, 'total')).toEqual(['bad'])
    expect(await setLevel(boss, randomUUID(), 'online')).toEqual(['bad'])
    expect(await status(boss, null)).toMatchObject({ level: null, next: null, missing: [], schedulerOk: true })
  })

  it('um estabelecimento não muda outro', async () => {
    const boss = await platformAdmin()
    const a = await newEstablishment()
    const b = await newEstablishment()
    await setLevel(boss, a, 'online')
    expect(await levelOf(b)).toBe('desligada')
    await setLevel(boss, b, 'online')
    await setLevel(boss, a, 'desligada')
    expect(await levelOf(b)).toBe('online')
    expect(await changes(b)).toHaveLength(1)
  })

  it('repetir o nível atual não grava nada', async () => {
    const boss = await platformAdmin()
    const est = await newEstablishment()
    expect(await setLevel(boss, est, 'desligada', [])).toEqual([])
    await setLevel(boss, est, 'online')
    expect(await setLevel(boss, est, 'online', [])).toEqual([])
    expect(await changes(est)).toHaveLength(1)
  })

  it('a migração não grava nível em nenhum estabelecimento', () => {
    const file = readdirSync('db/migrations').find((name) => name.endsWith('_payment_activation.sql'))!
    const body = readFileSync(`db/migrations/${file}`, 'utf8')
    // Só as funções gravam: fora do corpo delas não há comando que mexa em `payment_protection`.
    expect(body.replace(/\$\$[\s\S]*?\$\$/g, '')).not.toMatch(/\b(insert|update|delete)\b/i)
  })
})

describe('subir para completa', () => {
  it('não pula de desligada', async () => {
    const boss = await platformAdmin()
    const est = await newEstablishment()
    expect(await setLevel(boss, est, 'completa', FULL)).toEqual(['one_step'])
    expect(await levelOf(est)).toBe('desligada')
    expect(await changes(est)).toEqual([])
  })

  it('cita cada confirmação que falta e grava na auditoria a lista conferida', async () => {
    const boss = await platformAdmin()
    const est = await newEstablishment()
    await setLevel(boss, est, 'online')
    expect(await setLevel(boss, est, 'completa', [])).toEqual(['confirm_published', 'confirm_over_reserved'])
    expect(await setLevel(boss, est, 'completa', BOTH)).toEqual(['confirm_over_reserved'])
    expect(await setLevel(boss, est, 'completa', ['over_reserved'])).toEqual(['confirm_published'])
    expect(await levelOf(est)).toBe('online')
    expect(await setLevel(boss, est, 'completa', FULL)).toEqual([])
    expect(await levelOf(est)).toBe('completa')
    expect((await changes(est)).at(-1)).toEqual({ actor_id: boss,
      details: { from: 'online', to: 'completa', confirmations: FULL, overReserved: 0 } })
    expect(await status(boss, est)).toMatchObject({ level: 'completa', next: null, missing: [], confirm: [] })
  })

  it('a migração não grava nível em nenhum estabelecimento', () => {
    const file = readdirSync('db/migrations').find((name) => name.endsWith('_payment_metrics.sql'))!
    const body = readFileSync(`db/migrations/${file}`, 'utf8').replace(/\$(function)?\$[\s\S]*?\$(function)?\$/g, '')
    expect(body).not.toMatch(/\b(insert into|delete from|update) public\.(payment_protection|audit_log)\b/i)
  })

  it('cada nível aplica só as suas regras depois da mudança', async () => {
    const boss = await platformAdmin()
    const p = await place()
    const cashier = await member(p.id, 'cashier')
    const [{ id: tab }] = await root`select id from public.tabs where establishment_id = ${p.id}`
    const receive = async (cents: number) => {
      const [row] = await asUser(cashier, sql`select public.add_payment(${tab}, 'card', ${cents}, ${randomUUID()}::uuid, ${null}, ${null}) as r`)
      return row.r as string
    }
    await setLevel(boss, p.id, 'online')
    expect((await charge(p.hash, 3000)).id).toBeDefined()
    expect(await charge(await p.person(), 2000)).toEqual({ error: 'changed' })

    expect(await setLevel(boss, p.id, 'completa', FULL)).toEqual([])
    // Completa: o caixa não recebe o que está reservado, e a cobrança aberta segue reservando.
    expect(await receive(1001)).toBe('bad')

    expect(await setLevel(boss, p.id, 'online', [])).toEqual([])
    expect(await receive(1001)).toBe('ok')
    expect(await charge(await p.person(), 2000)).toEqual({ error: 'waiting' })

    expect(await setLevel(boss, p.id, 'desligada', [])).toEqual([])
    expect(await receive(100)).toBe('ok')
    const [{ n }] = await root`select count(*)::int as n from public.online_charges where establishment_id = ${p.id} and status in ('creating', 'pending')`
    expect(n).toBe(1)
  })

  it('desce de completa até desligada com cobranças abertas', async () => {
    const boss = await platformAdmin()
    const p = await place()
    await setLevel(boss, p.id, 'online')
    await setLevel(boss, p.id, 'completa', FULL)
    expect((await charge(p.hash, 1000)).id).toBeDefined()
    expect(await setLevel(boss, p.id, 'desligada', [])).toEqual([])
    expect(await levelOf(p.id)).toBe('desligada')
  })
})

describe('comandas com pago + reservado acima do total', () => {
  type Over = { count: number; tabs?: { id: string; spot: string; total: number; paid: number; reserved: number; over: number }[] }
  const over = async (user: string, est: string) => (await asUser(user, sql`select public.over_reserved_tabs(${est}) as r`))[0].r as Over

  it('dono e gerente veem as comandas; a plataforma, só a quantidade', async () => {
    const boss = await platformAdmin()
    const p = await place()
    const [{ id: tab }] = await root`select id from public.tabs where establishment_id = ${p.id}`
    expect(await over(p.owner, p.id)).toEqual({ count: 0, tabs: [] })
    await root`insert into public.online_charges (establishment_id, tab_id, amount_cents, kind, status, mp_user_id)
      values (${p.id}, ${tab}, 4000, 'pix', 'pending', '9')`
    // Reservado igual ao total não passa dele.
    expect((await over(p.owner, p.id)).count).toBe(0)
    await root`insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by)
      values (${p.id}, ${tab}, 'card', 1000, ${randomUUID()}, ${p.owner})`
    const expected = { count: 1, tabs: [{ id: tab, spot: 'Mesa 1 (Areia)', total: 4000, paid: 1000, reserved: 4000, over: 1000 }] }
    expect(await over(p.owner, p.id)).toEqual(expected)
    expect(await over(await member(p.id, 'manager'), p.id)).toEqual(expected)
    expect(await over(boss, p.id)).toEqual({ count: 1 })
    expect(await status(boss, p.id)).toMatchObject({ overReserved: 1 })
  })

  it('a lista não impede a subida: a pessoa confirma, e a quantidade fica na auditoria', async () => {
    const boss = await platformAdmin()
    const p = await place()
    await setLevel(boss, p.id, 'online')
    const [{ id: tab }] = await root`select id from public.tabs where establishment_id = ${p.id}`
    await root`insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by)
      values (${p.id}, ${tab}, 'card', 4100, ${randomUUID()}, ${p.owner})`
    expect((await over(boss, p.id)).count).toBe(1)
    expect(await setLevel(boss, p.id, 'completa', FULL)).toEqual([])
    expect((await changes(p.id)).at(-1)).toMatchObject({ details: { overReserved: 1 } })
  })

  it('os demais, e a gestão de outro estabelecimento, são recusados', async () => {
    const p = await place()
    const other = await place()
    const others = [await member(p.id, 'waiter'), await member(p.id, 'cashier'), await member(p.id, 'courier'), other.owner, await newUser()]
    for (const user of others) expect(await errorCode(over(user, p.id))).toBe(DENIED)
  })
})

describe('descer', () => {
  it('vale sempre, sem condições, sem apagar cobranças nem parcelas, e permite subir de novo', async () => {
    const boss = await platformAdmin()
    const p = await place()
    await setLevel(boss, p.id, 'online')
    expect((await charge(p.hash, 1000)).id).toBeDefined()
    const count = async () => (await root`select
      (select count(*)::int from public.online_charges where establishment_id = ${p.id} and status in ('creating', 'pending')) as charges,
      (select count(*)::int from public.payment_intents where establishment_id = ${p.id}) as intents`)[0]
    await scheduler(null)
    expect(await setLevel(boss, p.id, 'desligada', [])).toEqual([])
    expect(await levelOf(p.id)).toBe('desligada')
    expect(await count()).toEqual({ charges: 1, intents: 1 })
    expect((await changes(p.id)).at(-1)).toEqual({ actor_id: boss, details: { from: 'online', to: 'desligada', confirmations: [] } })
    await scheduler(1)
    // Cobrança com parcela não é legado: não impede subir de novo.
    expect(await setLevel(boss, p.id, 'online')).toEqual([])
    expect(await count()).toEqual({ charges: 1, intents: 1 })
  })

  it('de completa para online não confere nada', async () => {
    const boss = await platformAdmin()
    const est = await newEstablishment()
    await protectPayments(est, 'completa')
    await scheduler(null)
    expect(await status(boss, est)).toMatchObject({ level: 'completa', next: null, missing: [] })
    expect(await setLevel(boss, est, 'online', [])).toEqual([])
    expect(await levelOf(est)).toBe('online')
  })
})

describe('mudança durante uma cobrança', () => {
  it('não espera a cobrança em andamento, e ela conta na reserva do nível novo', async () => {
    const boss = await platformAdmin()
    const p = await place()
    const other = await p.person()
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let started!: (value: Started) => void
    const charged = new Promise<Started>((resolve) => { started = resolve })
    const open = getDb().transaction(async (tx) => {
      const [row] = await tx.execute(sql`select private.start_charge(${p.hash}, ${1}, 'pix', ${null}, ${4000}) as r`)
      started(row.r as Started)
      await held
    })
    expect((await charged).id).toBeDefined()
    try {
      expect(await setLevel(boss, p.id, 'online')).toEqual([])
    } finally {
      release()
      await open
    }
    expect(await charge(other, 100)).toEqual({ error: 'waiting' })
  })
})
