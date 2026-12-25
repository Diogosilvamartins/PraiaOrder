import 'server-only'
import { sql } from 'drizzle-orm'
import { withUser } from '@/db/with-user'
import type { BoardOrder } from './board'

/** Pedidos em aberto e os 30 últimos encerrados, do mais antigo para o mais novo. */
export async function orderBoard(userId: string, establishmentId: string): Promise<BoardOrder[]> {
  return withUser(userId, async (tx) =>
    (await tx.execute(sql`select public.order_board(${establishmentId}) as r`))[0].r as BoardOrder[])
}
