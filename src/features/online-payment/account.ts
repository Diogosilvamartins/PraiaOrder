import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from '@/db/client'
import { withUser } from '@/db/with-user'
import { renew, type Tokens } from './mercado-pago'
import { open, seal } from './secret-box'

const expiry = (t: Tokens) => new Date(Date.now() + t.expires_in * 1000).toISOString()

export async function saveAccount(userId: string, establishmentId: string, t: Tokens) {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`
    select public.save_payment_account(${establishmentId}, ${t.user_id}, ${seal(t.access_token, establishmentId)},
      ${seal(t.refresh_token, establishmentId)}, ${expiry(t)}::timestamptz, ${t.public_key ?? null}) as r`))
  return row.r as 'ok' | 'forbidden' | 'pix_open'
}

export async function removeAccount(userId: string, establishmentId: string) {
  if (!z.uuid().safeParse(establishmentId).success) return 'forbidden'
  const [row] = await withUser(userId, (tx) => tx.execute(sql`select public.remove_payment_account(${establishmentId}) as r`))
  return row.r as 'ok' | 'forbidden' | 'pix_open'
}

export async function hasAccount(userId: string, establishmentId: string) {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`select public.has_payment_account(${establishmentId}) as r`))
  return row.r === true
}

/** Contas conectadas antes do cartão na tela não têm a chave pública. */
export async function canTypeCard(userId: string, establishmentId: string) {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`select public.can_type_card(${establishmentId}) as r`))
  return row.r === true
}

/**
 * Chave para cobrar em nome do dono. Perto de vencer, renova; se a renovação falhar, a atual ainda vale por dias.
 * Com `mpUserId`, só devolve a chave se a conta conectada ainda for essa.
 */
export async function accessToken(establishmentId: string, mpUserId?: string): Promise<string | null> {
  const [row] = await getDb().execute(sql`select private.payment_token(${establishmentId}) as r`)
  const saved = row.r as { access: string; renew: boolean; account: string } | null
  if (!saved || (mpUserId !== undefined && saved.account !== mpUserId)) return null
  if (saved.renew) {
    const [claim] = await getDb().execute(sql`select private.claim_token_renewal(${establishmentId}) as r`)
    const previous = claim.r as string | null
    if (previous) {
      try {
        const t = await renew(open(previous, establishmentId))
        await getDb().execute(sql`select private.save_renewed_token(${establishmentId}, ${previous},
          ${seal(t.access_token, establishmentId)}, ${seal(t.refresh_token, establishmentId)}, ${expiry(t)}::timestamptz)`)
        return t.access_token
      } catch (error) {
        console.error('Renovação do Mercado Pago falhou', establishmentId, error instanceof Error ? error.message : '')
      }
    }
  }
  return open(saved.access, establishmentId)
}
