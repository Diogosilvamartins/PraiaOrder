import 'server-only'
import { sql } from 'drizzle-orm'
import { getDb } from '@/db/client'
import vercel from '../../../vercel.json'
import { reconcileScheduled, safeMessage } from './charges'
import { onlineEnabled } from './mercado-pago'

/**
 * Limites de uma execução: cobranças ao todo, cobranças por vez e até quando ainda se separa mais uma leva.
 * Com os prazos do Mercado Pago, a última leva termina dentro do `maxDuration` da rota.
 */
const LIMITS = { charges: 100, chunk: 10, ms: 30_000 }
/** Maior que o `maxDuration` da rota: a trava só vence sozinha se a execução tiver morrido. */
const LEASE_SECONDS = 120
/** Estabelecimentos com legado adotados por execução; cada um, até o lote do banco. O resto fica para a próxima. */
const LEGACY_PLACES = 20

/**
 * Dá parcela às cobranças anteriores à correção, um estabelecimento por transação. A falha de um não impede
 * os outros nem a consulta.
 */
async function adoptLegacy() {
  const db = getDb()
  const places = await db.execute(sql`select private.legacy_places(${LEGACY_PLACES}::integer) as id`)
  for (const { id } of Array.from(places)) {
    try {
      await db.execute(sql`select private.adopt_legacy(${id as string}::uuid)`)
    } catch (error) {
      console.error('Legado sem adoção', id, safeMessage(error))
    }
  }
}

/** Minutos entre execuções, para as formas de cron que o agendamento usa; nas outras, nulo. */
export function minutesBetween(cron: string): number | null {
  const [minute, hour, ...rest] = cron.split(' ')
  if (rest.length !== 3 || rest.some((field) => field !== '*')) return null
  const fixed = /^\d+$/
  if (hour !== '*') return fixed.test(minute) && fixed.test(hour) ? 24 * 60 : null
  if (fixed.test(minute)) return 60
  if (minute === '*') return 1
  const step = /^\*\/([1-9]\d*)$/.exec(minute)
  return step ? Number(step[1]) : null
}

/**
 * Frequência a informar em cada execução: a do único agendamento do `vercel.json`,
 * ou a de outro agendador, informada por `RECONCILE_EVERY_MINUTES`. Não muda o que a execução faz.
 */
export const everyMinutes = (configured?: number) =>
  configured ?? minutesBetween(vercel.schedules['conciliar-pagamentos'].schedule)

export type Run = { checked: number; changed: number; failed: number; establishments: string[] }

/**
 * Conciliação global: uma execução por vez, em levas, até acabarem as pendências elegíveis ou o limite.
 * Com outra em andamento, ou com um id que já rodou, não faz nada.
 */
export async function runSchedule(externalId: string | null, everyMinutes: number | null, limits = LIMITS): Promise<Run> {
  const db = getDb()
  const total = { checked: 0, changed: 0, failed: 0 }
  const places = new Set<string>()
  const [{ r: run }] = await db.execute(sql`select private.begin_run(${externalId}, ${everyMinutes}::integer, ${LEASE_SECONDS}::integer) as r`)
  if (run === null) return { ...total, establishments: [] }
  const end = (ok: boolean) => db.execute(sql`
    select private.end_run(${run}::bigint, ${ok}, ${total.checked}::integer, ${total.changed}::integer, ${total.failed}::integer)`)
  try {
    // Antes da consulta, e fora do tempo dela: a de conta indisponível já sai marcada para resolução manual.
    await adoptLegacy()
    const started = Date.now()
    while (onlineEnabled() && total.checked < limits.charges && Date.now() - started < limits.ms) {
      const size = Math.min(limits.chunk, limits.charges - total.checked)
      let claimed = Array.from(await db.execute(sql`select * from private.claim_batch(${run}::bigint, ${size}::integer)`))
      // Uma única leva complementar, sem disputar vagas com pendências ou avisos.
      const extra = claimed.length === 0
      if (extra && Date.now() - started < limits.ms) {
        claimed = Array.from(await db.execute(sql`select * from private.claim_paid_recheck(${run}::bigint, ${size}::integer)`))
      }
      if (claimed.length === 0) break
      total.checked += claimed.length
      const done = await reconcileScheduled(claimed as unknown as Parameters<typeof reconcileScheduled>[0])
      total.changed += done.changed
      total.failed += done.failed
      for (const id of done.establishments) places.add(id)
      if (extra) break
    }
  } catch (error) {
    // Se nem isto gravar, a trava vence sozinha.
    await end(false).catch((failure) => console.error('Execução da conciliação sem fechamento', safeMessage(failure)))
    throw error
  }
  await end(true)
  return { ...total, establishments: [...places] }
}
