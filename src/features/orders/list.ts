import 'server-only'
import { sql } from 'drizzle-orm'
import { withUser } from '@/db/with-user'
import type { BoardOrder } from './board'

/** Pedidos em aberto e os 30 últimos encerrados, do mais antigo para o mais novo. */
export async function orderBoard(userId: string, establishmentId: string): Promise<BoardOrder[]> {
  return withUser(userId, async (tx) =>
    (await tx.execute(sql`select public.order_board(${establishmentId}) as r`))[0].r as BoardOrder[])
}

export async function saleRequests(userId: string, est: string, orders: BoardOrder[]) {
  const ids = `{${orders.map((o) => o.id).join(',')}}`
  const [row] = await withUser(userId, (tx) => tx.execute(sql`select public.sale_requests(${est}, ${ids}::uuid[]) as r`))
  return row.r as {
    states: Record<string, BoardOrder['requestState']>
    queue: { id: string; number: number; spot: string; cents: number; delivered: boolean; name: string | null; reason: string }[]
  } | null
}
