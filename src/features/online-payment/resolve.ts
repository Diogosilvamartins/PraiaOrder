import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'
import { requestRefund, reviewRefund } from './refunds'
import { cancelPix, type CancelResult } from './cancel'
import { reconcileNow, type Consulted, type Unresolved } from './charges'
import type { LegacyLine } from './legacy-groups'

/** Estrito: o corpo não traz valor, autorizador nem data. A justificativa é conferida pelo banco. */
const input = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('ask-refund'), id: z.uuid(), cents: z.number().int().positive().max(100_000_000),
    previous: z.number().int().min(0).max(100_000_000), reason: z.string().trim().min(10).max(500) }),
  z.strictObject({ kind: z.literal('review-refund'), id: z.uuid(), choice: z.enum(['approve', 'reject', 'check']), reason: z.string().max(500) }),
  z.strictObject({ kind: z.literal('reconcile'), id: z.uuid().optional() }),
  z.strictObject({ kind: z.literal('cancel-pix'), id: z.uuid(), reason: z.string().max(600) }),
  z.strictObject({
    kind: z.literal('resolve'), id: z.uuid(), decision: z.enum(['charged', 'not_charged']),
    reason: z.string().max(600), evidence: z.string().max(600),
    // O estado que a pessoa viu na tela ao decidir.
    seen: z.enum(['creating', 'waiting_pix', 'in_review', 'uncertain']),
  }),
  // `id` é a comanda. A evidência é opcional.
  z.strictObject({ kind: z.literal('release-tab'), id: z.uuid(), reason: z.string().max(600), evidence: z.string().max(600).optional() }),
  // `id` é o pedido de delivery. Conclui a entrega sem receber na porta; a evidência é opcional.
  z.strictObject({ kind: z.literal('deliver-with-debt'), id: z.uuid(), reason: z.string().max(600), evidence: z.string().max(600).optional() }),
  // `id` é o registro da decisão que se desfaz: de cobrança, baixa, recebimento de pendência ou excedente.
  z.strictObject({ kind: z.literal('revert'), id: z.uuid(), reason: z.string().max(600), evidence: z.string().max(600) }),
  // `id` é a pendência. A classificação não tem valor padrão: quem baixa escolhe.
  z.strictObject({
    kind: z.literal('write-off'), id: z.uuid(), classification: z.enum(['prejuizo', 'cortesia']),
    reason: z.string().max(600), evidence: z.string().max(600),
  }),
  // `id` é a pendência. `key` identifica o envio: repetir não recebe 2 vezes.
  z.strictObject({
    kind: z.literal('receive-debt'), id: z.uuid(), method: z.enum(['cash', 'card', 'pix']), cents: z.number().int().min(1).max(100_000_000),
    key: z.uuid(), reason: z.string().max(600), evidence: z.string().max(600),
  }),
  // `id` é o excedente. Nada tem valor padrão. O meio vale para a devolução; destinação e autorização, para o
  // destinado, e o banco exige cada um. `date` é a da devolução ou a da autorização.
  z.strictObject({
    kind: z.literal('resolve-excess'), id: z.uuid(), outcome: z.enum(['returned', 'destined']),
    cents: z.number().int().min(1).max(100_000_000), date: z.iso.date(), key: z.uuid(),
    method: z.enum(['cash', 'card', 'pix', 'mercado_pago']).optional(),
    destination: z.string().max(600).optional(), consent: z.string().max(600).optional(),
    reason: z.string().max(600), evidence: z.string().max(600),
  }),
])

export type ResolveResult = 'ok' | 'stale' | 'forbidden' | 'bad' | 'in_review'
/** Os valores da comanda que uma ação financeira pode mudar, em centavos. */
export type TabValues = Record<'total' | 'paid' | 'refunded' | 'reserved' | 'available' | 'refund_due' | 'pending'
  | 'loss' | 'courtesy' | 'excess', number>
/** Como a comanda estava antes da reversão e como ficou. */
export type Reverted = { before: TabValues; after: TabValues }
export type MoneyResult = ({ result: 'ok' } & Partial<Consulted> & Partial<Reverted>) | { result: CancelResult | ResolveResult | 'refund_failed' }
type Resolution = Extract<z.infer<typeof input>, { kind: 'resolve' }>
type Settlement = Extract<z.infer<typeof input>, { kind: 'release-tab' | 'deliver-with-debt' | 'revert' | 'write-off' | 'receive-debt' | 'resolve-excess' }>

export type Case = {
  id: string; spot: string; cents: number; kind: 'pix' | 'card'; state: Resolution['seen']; mark: string; attempts: number
  createdAt: Date; history: { from: string | null; to: string | null; origin: string; reason: string | null; at: string }[]
  /** Valores atuais da comanda. */
  total: number; paid: number; reserved: number
  /** O Mercado Pago confirmou análise: "não cobrado" não é aceito. */
  inReview: boolean
}

/** Os casos da tela Pagamentos. Para quem não é dono nem gerente, o banco devolve a lista vazia. */
export async function listCases(userId: string, establishmentId: string): Promise<Case[]> {
  return withUser(userId, async (tx) => Array.from(await tx.execute(sql`
    select c.charge_id as id, c.spot, c.cents, c.kind, c.state, c.mark, c.attempts, c.created_at as "createdAt", c.history,
      v.total, v.paid, v.reserved, v.in_review as "inReview"
    from public.payment_cases(${establishmentId}::uuid) c
    join public.payment_case_values(${establishmentId}::uuid) v using (charge_id)
    order by c.created_at, c.charge_id`)).map((row) => ({ ...row, createdAt: new Date(row.createdAt as string) })) as Case[])
}

/** `minutes` é a idade do registro. */
type Aged = { tabId: string; spot: string; cents: number; minutes: number; since: string }
export type Debt = Aged & { /** A pendência: é o que se baixa ou recebe. */ id: string; reason: string; evidence: string; by: string | null; charges: number }
export type Decided = Aged & {
  /** O registro da decisão, que é o que se reverte. */
  id: string; decision: 'charged' | 'not_charged'; by: string | null; reason: string; evidence: string
  closed: boolean; total: number; paid: number; reserved: number
}
/** Valor pago a mais, sem desfecho. `ownerOnly`: só o dono pode registrar a devolução (K2). */
export type Excess = Aged & { id: string; origin: 'overpaid' | 'legacy' | 'duplicate_order'; ownerOnly: boolean
  /** A comanda tem pagamento em contestação. */
  disputed: boolean }
export type Watch = { debts: Debt[]; excess: Excess[]; over: Aged[]; decided: Decided[] }

/** Decisões sobre cobrança, comandas acima do total e o resumo de pendências e excedentes abertos. Para quem não é dono nem gerente, vêm vazias. */
export async function listWatch(userId: string, establishmentId: string): Promise<Watch> {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`select public.money_watch(${establishmentId}::uuid) as r`))
  return (row.r as Watch | null) ?? { debts: [], excess: [], over: [], decided: [] }
}

type Move = { cents: number; reason: string | null; evidence: string | null; by: string | null; at: string }
export type DebtRecord = {
  id: string; spot: string; minutes: number
  pending: number; loss: number; courtesy: number; received: number
  /** Cobranças online ainda sem resultado: sem baixa nem recebimento. */
  charges: number
  history: (Move & { kind: string; classification: 'prejuizo' | 'cortesia' | null })[]
  /** `id` é o registro que se reverte; `cents`, o valor que volta. */
  undo: { id: string; kind: 'write_off' | 'receive'; cents: number; classification: 'prejuizo' | 'cortesia' | null; backToLoss: number }[]
}
export type ExcessRecord = {
  id: string; spot: string; minutes: number; origin: Excess['origin']; ownerOnly: boolean; disputed: boolean
  /** O que ainda está sem desfecho, e o que já teve. */
  cents: number; returned: number; destined: number
  history: (Move & { kind: string; destination: string | null; consent: string | null; date: string | null })[]
  /** `openBefore` e `openAfter`: o sem desfecho antes e depois de reverter. */
  undo: { id: string; kind: 'returned' | 'destined'; cents: number; openBefore: number; openAfter: number }[]
}
export type Records = { debts: DebtRecord[]; excess: ExcessRecord[] }

/** Pendências, baixadas e excedentes, com histórico. Para quem não é dono nem gerente, vêm vazios. */
export async function listRecords(userId: string, establishmentId: string): Promise<Records> {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`select public.money_records(${establishmentId}::uuid) as r`))
  return (row.r as Records | null) ?? { debts: [], excess: [] }
}

/** As cobranças anteriores à correção, por grupo. Para quem não é dono nem gerente, vem vazio. */
export async function listInventory(userId: string, establishmentId: string): Promise<LegacyLine[]> {
  return withUser(userId, async (tx) => Array.from(await tx.execute(sql`
    select grp, quantity, cents from public.payment_inventory(${establishmentId}::uuid)`))
    .map((row) => ({ ...row, cents: Number(row.cents) })) as LegacyLine[])
}

type Amount = { count: number; cents: number }
/** O que `public.payment_metrics` devolve. Cada classe de valor vem em separado. */
export type Metrics = {
  unresolved: (Amount & { state: string; oldestMinutes: number })[]
  manual: { open: number; resolved: number; avgMinutes: number | null }
  duplicates: number
  debts: Amount; excess: Amount; loss: Amount; courtesy: Amount
  recovery: { loss: number; courtesy: number }
  pixCancels: { cancelled: number; unconfirmed: number }
  queries: { lastOkAt: string | null; failures: number }
}
export type OverReserved = { id: string; spot: string; total: number; paid: number; reserved: number; over: number }

/** Os números e as comandas a conferir. Só para dono e gerente: o banco confere o papel. */
export async function listMetrics(userId: string, establishmentId: string): Promise<{ metrics: Metrics | null; over: OverReserved[] }> {
  return withUser(userId, async (tx) => {
    const [numbers] = await tx.execute(sql`select public.payment_metrics(${establishmentId}::uuid) as r`)
    const metrics = numbers.r as Metrics | null
    // A lista recusa quem não é da gestão: sem métricas, não se pergunta.
    if (!metrics) return { metrics, over: [] }
    const [list] = await tx.execute(sql`select public.over_reserved_tabs(${establishmentId}::uuid) as r`)
    return { metrics, over: (list.r as { tabs: OverReserved[] }).tabs }
  })
}

/** Separa e consulta já as pendências do estabelecimento, ou só `id`. O banco confere o papel. */
async function consultNow(userId: string, establishmentId: string, id?: string): Promise<Consulted | 'forbidden'> {
  let claimed: Unresolved[]
  try {
    // A transação acaba aqui: nenhuma fica aberta durante a chamada ao Mercado Pago.
    claimed = await withUser(userId, async (tx) => Array.from(await tx.execute(sql`
      select * from public.claim_now(${establishmentId}::uuid, ${id ?? null}::uuid)`)) as Unresolved[])
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === '42501') return 'forbidden'
    throw error
  }
  return reconcileNow(claimed)
}

/**
 * Decisão manual sobre uma cobrança sem prova. Antes de gravar, consulta o Mercado Pago e, num Pix ainda aberto
 * que vai ser dado como não cobrado, tenta cancelar a ordem. Prova nova vence: o banco responde `stale`.
 */
async function resolveCharge(userId: string, establishmentId: string, d: Resolution): Promise<ResolveResult> {
  const check = () => withUser(userId, async (tx) => (await tx.execute(sql`select public.check_resolution(
    ${establishmentId}::uuid, ${d.id}::uuid, ${d.decision}, ${d.reason}, ${d.evidence}, ${d.seen}) as r`))[0].r as ResolveResult | 'cancel')
  // Quem não pode decidir, ou decide sobre uma tela velha, não provoca consulta nem cancelamento.
  const before = await check()
  if (before === 'forbidden' || before === 'bad' || before === 'stale') return before
  // Falha na consulta não impede a decisão: o que vale é o que o banco sabe.
  if (await consultNow(userId, establishmentId, d.id) === 'forbidden') return 'forbidden'
  // Só cancela se, depois da consulta, a decisão continuar permitida e faltar apenas isso.
  if (await check() === 'cancel') await cancelPix(userId, establishmentId, d.id, d.reason)
  const [row] = await withUser(userId, (tx) => tx.execute(sql`
    select public.resolve_charge(${d.id}::uuid, ${d.decision}, ${d.reason}, ${d.evidence}, ${d.seen}) as r`))
  return row.r as ResolveResult
}

function settlement(a: Settlement) {
  switch (a.kind) {
    case 'release-tab': return sql`select public.release_tab(${a.id}::uuid, ${a.reason}, ${a.evidence ?? null}) as r`
    case 'deliver-with-debt': return sql`select public.deliver_with_debt(${a.id}::uuid, ${a.reason}, ${a.evidence ?? null}) as r`
    case 'revert': return sql`select public.revert_action(${a.id}::uuid, ${a.reason}, ${a.evidence}) as r`
    case 'write-off': return sql`select public.write_off_debt(${a.id}::uuid, ${a.classification}, ${a.reason}, ${a.evidence}) as r`
    case 'receive-debt': return sql`select public.receive_debt(${a.id}::uuid, ${a.method}, ${a.cents}::integer, ${a.key}::uuid,
      ${a.reason}, ${a.evidence}) as r`
    case 'resolve-excess': return sql`select public.resolve_excess(${a.id}::uuid, ${a.outcome}, ${a.cents}::integer,
      ${a.method ?? null}, ${a.date}::date, ${a.destination ?? null}, ${a.consent ?? null}, ${a.reason}, ${a.evidence},
      ${a.key}::uuid) as r`
  }
}

/** Liberar a mesa, entregar com pendência, reverter, baixar, receber pendência ou resolver excedente. Não consulta o Mercado Pago. */
async function settle(userId: string, establishmentId: string, a: Settlement): Promise<{ result: ResolveResult } & Partial<Reverted>> {
  return withUser(userId, async (tx) => {
    // Excedente é da gestão local. O servidor confere o papel na barraca da rota, e o banco, na do registro.
    if (a.kind === 'resolve-excess') {
      const [mine] = await tx.execute(sql`select 1 from public.memberships where establishment_id = ${establishmentId}::uuid
        and user_id = ${userId}::uuid and role in ('owner', 'manager')`)
      if (!mine) return { result: 'forbidden' }
    }
    const result = (await tx.execute(settlement(a)))[0].r as ResolveResult
    if (a.kind !== 'revert' || result !== 'ok') return { result }
    const [row] = await tx.execute(sql`select public.reversal_values(${a.id}::uuid) as r`)
    return { result, ...(row.r as Reverted) }
  })
}

/** Ações financeiras da equipe. Papel e estabelecimento são conferidos pelo banco. */
export async function moneyAct(userId: string, establishmentId: string, body: unknown): Promise<MoneyResult> {
  const parsed = input.safeParse(body)
  if (!parsed.success || !z.uuid().safeParse(establishmentId).success) return { result: 'bad' }
  const action = parsed.data
  if (action.kind === 'ask-refund') return { result: await requestRefund(userId, establishmentId, action.id, action.cents, action.previous, action.reason) }
  if (action.kind === 'review-refund') return { result: await reviewRefund(userId, establishmentId, action.id, action.choice, action.reason) }
  if (action.kind === 'cancel-pix') return { result: await cancelPix(userId, establishmentId, action.id, action.reason) }
  if (action.kind === 'resolve') return { result: await resolveCharge(userId, establishmentId, action) }
  if (action.kind !== 'reconcile') return settle(userId, establishmentId, action)
  const consulted = await consultNow(userId, establishmentId, action.id)
  return consulted === 'forbidden' ? { result: 'forbidden' } : { result: 'ok', ...consulted }
}
