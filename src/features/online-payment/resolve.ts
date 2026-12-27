import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'
import { cancelPix, type CancelResult } from './cancel'
import { reconcileNow, type Consulted, type Unresolved } from './charges'

/** Estrito: o corpo não traz valor, autorizador nem data. A justificativa é conferida pelo banco. */
const input = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('reconcile'), id: z.uuid().optional() }),
  z.strictObject({ kind: z.literal('cancel-pix'), id: z.uuid(), reason: z.string().max(600) }),
  z.strictObject({
    kind: z.literal('resolve'), id: z.uuid(), decision: z.enum(['charged', 'not_charged']),
    reason: z.string().max(600), evidence: z.string().max(600),
    // O estado que a pessoa viu na tela ao decidir.
    seen: z.enum(['creating', 'waiting_pix', 'in_review', 'uncertain']),
  }),
])

export type ResolveResult = 'ok' | 'stale' | 'forbidden' | 'bad' | 'in_review'
export type MoneyResult = ({ result: 'ok' } & Partial<Consulted>) | { result: CancelResult | ResolveResult }
type Resolution = Extract<z.infer<typeof input>, { kind: 'resolve' }>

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

/** Ações financeiras da equipe. Papel e estabelecimento são conferidos pelo banco. */
export async function moneyAct(userId: string, establishmentId: string, body: unknown): Promise<MoneyResult> {
  const parsed = input.safeParse(body)
  if (!parsed.success || !z.uuid().safeParse(establishmentId).success) return { result: 'bad' }
  const action = parsed.data
  if (action.kind === 'cancel-pix') return { result: await cancelPix(userId, establishmentId, action.id, action.reason) }
  if (action.kind === 'resolve') return { result: await resolveCharge(userId, establishmentId, action) }
  const consulted = await consultNow(userId, establishmentId, action.id)
  return consulted === 'forbidden' ? { result: 'forbidden' } : { result: 'ok', ...consulted }
}
