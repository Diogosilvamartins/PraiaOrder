import 'server-only'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'
import { onlineEnabled } from '@/features/online-payment/mercado-pago'
import { DONENESS } from '@/features/orders/doneness'
import type { CashResult, CashState, PdvView, SaleResult } from './types'

/** Uma consulta só para as duas partes, na mesma transação. */
export async function pdv(userId: string, establishmentId: string): Promise<{ view: PdvView; cash: CashState }> {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`
    select public.pdv_view(${establishmentId}) as view, public.cash_state(${establishmentId}) as cash`))
  if (row.view && !onlineEnabled()) (row.view as PdvView).online = false
  return row as { view: PdvView; cash: CashState }
}

/** O cardápio e as mesas, para lançar um pedido direto na mesa. */
export async function saleView(userId: string, establishmentId: string): Promise<PdvView> {
  return withUser(userId, async (tx) => (await tx.execute(sql`select public.pdv_view(${establishmentId}) as r`))[0].r as PdvView)
}

const cash = z.number().int().min(0).max(10_000_000)
const input = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('open'), cents: cash }),
  z.object({ kind: z.literal('move'), id: z.uuid(), move: z.enum(['withdrawal', 'deposit']), cents: cash.min(1), note: z.string().trim().max(100), key: z.uuid() }),
  z.object({ kind: z.literal('close'), id: z.uuid(), counted: cash, note: z.string().trim().max(200) }),
  z.object({
    kind: z.literal('sale'), separateFrom: z.uuid().optional(), key: z.uuid(), note: z.string().max(200), spotId: z.uuid().nullable(), place: z.string().max(40),
    method: z.enum(['cash', 'pix', 'credit', 'debit', 'online']).nullable(), cents: z.number().int().min(0).max(1_000_000_000), handed: z.boolean(),
    items: z.array(z.object({
      productId: z.uuid(), quantity: z.number().int().min(1).max(20), optionIds: z.array(z.uuid()).max(20), doneness: z.enum(DONENESS).nullish(),
    })).min(1).max(30),
  }),
])

const statement = (est: string, a: z.infer<typeof input>): SQL => {
  switch (a.kind) {
    case 'open': return sql`select public.open_cash(${est}, ${a.cents}) as r`
    case 'move': return sql`select public.move_cash(${a.id}, ${a.move}, ${a.cents}, ${a.note}, ${a.key}) as r`
    case 'close': return sql`select public.close_cash(${a.id}, ${a.counted}, ${a.note}) as r`
    case 'sale': return sql`select public.pdv_sale(${est}, ${a.key}, ${JSON.stringify(a.items)}::jsonb, ${a.note}, ${a.spotId}::uuid,
      ${a.place}, ${a.method}::text, ${a.cents}, ${a.handed}) as r`
  }
}

/** Venda ou caixa. Perfil, preço e caixa aberto são conferidos pela função no banco. */
export async function pdvAct(userId: string, establishmentId: string, body: unknown): Promise<SaleResult | CashResult> {
  const parsed = input.safeParse(body)
  if (!parsed.success || !z.uuid().safeParse(establishmentId).success) return { error: 'invalid' }
  if (parsed.data.kind === 'sale' && parsed.data.method === 'online' && !onlineEnabled()) return { error: 'offline' }
  const action = parsed.data
  return withUser(userId, async (tx) => {
    if (action.kind === 'sale' && action.method) {
      // Serializa duas abas do operador. Reenvios com a chave original continuam idempotentes.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${establishmentId + ':' + userId}, 45))`)
      const [current] = await tx.execute(sql`select public.pdv_view(${establishmentId}) as v`)
      const view = current.v as PdvView | null
      const pending = view?.checkouts ?? []
      const spot = view?.spots.find((s) => s.id === action.spotId)
      const destination = spot ? `${spot.name} (${spot.sector})` : action.place.trim()
      const similar = pending.find((c) => c.cents === action.cents && c.place === destination)
      if (similar && similar.key !== action.separateFrom && !pending.some((c) => c.key === action.key)) {
        const [prior] = await tx.execute(sql`select 1 from public.orders where establishment_id = ${establishmentId}
          and idempotency_key = ${action.key} and created_by = ${userId} limit 1`)
        if (!prior) return { similar }
      }
    }
    const [row] = await tx.execute(statement(establishmentId, action))
    return action.kind === 'sale' ? (row.r as SaleResult) : { result: row.r as CashResult['result'] }
  })
}
