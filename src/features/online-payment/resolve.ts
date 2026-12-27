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
])

export type MoneyResult = ({ result: 'ok' } & Partial<Consulted>) | { result: CancelResult }

/** Ações financeiras da equipe. Papel e estabelecimento são conferidos pelo banco. */
export async function moneyAct(userId: string, establishmentId: string, body: unknown): Promise<MoneyResult> {
  const parsed = input.safeParse(body)
  if (!parsed.success || !z.uuid().safeParse(establishmentId).success) return { result: 'bad' }
  const action = parsed.data
  if (action.kind === 'cancel-pix') return { result: await cancelPix(userId, establishmentId, action.id, action.reason) }
  let claimed: Unresolved[]
  try {
    // A transação acaba aqui: nenhuma fica aberta durante a chamada ao Mercado Pago.
    claimed = await withUser(userId, async (tx) => Array.from(await tx.execute(sql`
      select * from public.claim_now(${establishmentId}::uuid, ${action.id ?? null}::uuid)`)) as Unresolved[])
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === '42501') return { result: 'forbidden' }
    throw error
  }
  return { result: 'ok', ...await reconcileNow(claimed) }
}
