import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'
import type { CustomerTab, PaymentView } from '@/features/customer/session'
import { qrImage } from '@/features/qr-image'

export type Checkout = PaymentView & {
  number: number; place: string; cents: number; subtotal: number; created: string; note: string
  lines: { name: string; details: string; quantity: number; cents: number }[]
  paid: 'card' | 'pix' | null; blocked: boolean; publicKey: string | null; charge: CustomerTab['charge']
}

export async function checkout(userId: string, est: string, sale: string) {
  if (!z.uuid().safeParse(sale).success) return null
  const [row] = await withUser(userId, (tx) => tx.execute(sql`select public.pdv_checkout(${est}, ${sale}) as r`))
  const view = row.r as Checkout | { error: string }
  if ('error' in view) return null
  if (view.charge?.kind === 'pix' && view.charge.code) view.charge.qr = await qrImage(view.charge.code)
  return view
}
