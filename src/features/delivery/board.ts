import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'
import type { DeliveryBoard } from './types'

/** null para quem não trabalha com entregas. O entregador recebe só o que pode levar e o que é dele. */
export async function deliveryBoard(userId: string, establishmentId: string): Promise<DeliveryBoard | null> {
  if (!z.uuid().safeParse(establishmentId).success) return null
  return withUser(userId, async (tx) =>
    (await tx.execute(sql`select public.delivery_board(${establishmentId}) as r`))[0].r as DeliveryBoard | null)
}

const input = z.object({
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().min(0).max(1_000_000).transform(Math.round),
})

/** Guarda a posição só enquanto a pessoa tem entrega na rua ('ok'); sem nenhuma, 'idle'. */
export async function savePosition(userId: string, establishmentId: string, body: unknown): Promise<'ok' | 'idle' | 'forbidden' | 'bad'> {
  const parsed = input.safeParse(body)
  if (!parsed.success || !z.uuid().safeParse(establishmentId).success) return 'bad'
  const { lat, lng, accuracy } = parsed.data
  return withUser(userId, async (tx) =>
    (await tx.execute(sql`select public.courier_position(${establishmentId}, ${lat}, ${lng}, ${accuracy}) as r`))[0].r as 'ok' | 'idle' | 'forbidden')
}
