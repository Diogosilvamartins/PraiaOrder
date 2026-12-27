import 'server-only'
import { sql } from 'drizzle-orm'
import webpush from 'web-push'
import { getDb } from '@/db/client'
import { withUser } from '@/db/with-user'
import { env } from '@/env'
import { open, seal } from '@/features/online-payment/secret-box'
import type { Feed } from '@/features/service/staff'
import { alertText, subscriptionInput } from './input'

type Keys = { publicKey: string; privateKey: string }

/** Gerada no primeiro uso e guardada cifrada: ninguém precisa copiar segredo para lugar nenhum. */
async function keys(): Promise<Keys> {
  const read = async () => (await getDb().execute(sql`select public_key, sealed_private from private.push_key()`))[0] as
    { public_key: string; sealed_private: string } | undefined
  let row = await read()
  if (!row) {
    const fresh = webpush.generateVAPIDKeys()
    await getDb().execute(sql`select private.init_push_key(${fresh.publicKey}, ${seal(fresh.privateKey, 'web-push')})`)
    row = (await read())!
  }
  return { publicKey: row.public_key, privateKey: open(row.sealed_private, 'web-push') }
}

export const publicKey = async () => (await keys()).publicKey

const alertsOf = async (userId: string, establishmentId: string): Promise<string[] | null> => {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`select public.staff_feed(${establishmentId}) as feed`))
  return (row.feed as Feed | null)?.alerts ?? null
}

export async function subscribe(userId: string, establishmentId: string, input: unknown): Promise<'ok' | 'bad' | 'forbidden'> {
  const parsed = subscriptionInput.safeParse(input)
  if (!parsed.success) return 'bad'
  // O que já está na tela agora não vira aviso.
  const known = await alertsOf(userId, establishmentId)
  if (!known) return 'forbidden'
  const { endpoint, keys: k } = parsed.data
  await withUser(userId, (tx) => tx.execute(sql`
    select public.save_push_subscription(${establishmentId}, ${endpoint}, ${k.p256dh}, ${k.auth}, ${sql.param(known)}::text[])`))
  return 'ok'
}

export const unsubscribe = (userId: string, endpoint: string | null) =>
  withUser(userId, (tx) => tx.execute(sql`select public.remove_push_subscriptions(${endpoint})`))

type Target = { id: string; establishment_id: string; user_id: string; endpoint: string; p256dh: string; auth: string }
export type Send = (target: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string) => Promise<unknown>

const send: Send = async (target, payload) => {
  const vapid = await keys()
  const subject = env().APP_URL.startsWith('https:') ? env().APP_URL : 'mailto:dev@praia-order.invalid'
  return webpush.sendNotification(target, payload, {
    TTL: 600, urgency: 'high', timeout: 5_000, vapidDetails: { subject, ...vapid },
  })
}

/** Manda para cada aparelho inscrito o que ele ainda não recebeu, com as mesmas regras do som na tela. */
export async function notify(where: { establishmentId: string } | { hash: string }, deliver: Send = send): Promise<void> {
  try {
    const [est, hash] = 'hash' in where ? [null, where.hash] : [where.establishmentId, null]
    const targets = Array.from(await getDb().execute(sql`select * from private.push_targets(${est}::uuid, ${hash}::text)`)) as Target[]
    await Promise.all(targets.map(async (t) => {
      const alerts = await alertsOf(t.user_id, t.establishment_id)
      // Quem saiu da equipe deixa de ser avisado.
      if (!alerts) return getDb().execute(sql`select private.push_drop(${t.id})`)
      const [{ fresh }] = await getDb().execute(sql`select private.push_claim(${t.id}, ${sql.param(alerts)}::text[]) as fresh`) as unknown as { fresh: string[] }[]
      if (!fresh.length) return
      try {
        await deliver({ endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } },
          JSON.stringify({ body: alertText(fresh), url: `/e/${t.establishment_id}` }))
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode
        if (status === 404 || status === 410) await getDb().execute(sql`select private.push_drop(${t.id})`)
        else console.error('Aviso no celular não saiu', status ?? (error instanceof Error ? error.message : ''))
      }
    }))
  } catch (error) {
    console.error('Aviso no celular falhou', error instanceof Error ? error.message : '')
  }
}
