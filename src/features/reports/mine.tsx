import 'server-only'
import { sql } from 'drizzle-orm'
import Link from 'next/link'
import { withUser } from '@/db/with-user'
import { fullDay, today } from '@/features/day'
import { formatPercent } from '@/features/menu/pricing'
import { formatPrice } from '@/features/money'
import { periodOf, PERIODS } from './period'

export type Commission = { percent: number; orders: number; cents: number; commission: number; pending: number; fee: number }

/** null para quem não é garçom. */
export async function myCommission(userId: string, establishmentId: string, from: string, to: string): Promise<Commission | null> {
  const [row] = await withUser(userId, (tx) => tx.execute(sql`select public.my_commission(${establishmentId}, ${from}::date, ${to}::date) as r`))
  return row.r as Commission | null
}

const CHOICES = ['hoje', '7d', 'mes'] as const

/** No Início do garçom: a comissão dele, em um toque por período. */
export async function MyCommission({ userId, establishmentId, periodo }: { userId: string; establishmentId: string; periodo?: string }) {
  const period = periodOf({ periodo: CHOICES.find((c) => c === periodo) ?? 'hoje' }, today())
  const mine = await myCommission(userId, establishmentId, period.from, period.to)
  if (!mine || mine.percent <= 0) return null
  return (
    <section aria-label="Minha comissão" className="card space-y-4">
      <h2 className="text-2xl font-bold">Minha comissão</h2>
      <nav aria-label="Período" className="grid grid-cols-3 rounded-control border border-field bg-white p-1">
        {CHOICES.map((id) => (
          <Link key={id} href={`/e/${establishmentId}?periodo=${id}`} scroll={false} replace aria-current={period.id === id ? 'page' : undefined}
            className={`flex min-h-12 items-center justify-center rounded-lg px-1 text-base font-bold ${period.id === id ? 'bg-brand text-white' : ''}`}>{PERIODS[id]}</Link>
        ))}
      </nav>
      <p><strong className="block font-display text-4xl">{formatPrice(mine.commission)}</strong>
        <span className="block text-muted">{formatPercent(mine.percent)} sobre o que você atendeu e já foi pago{period.id === 'hoje' ? `, ${fullDay(period.to)}` : ''}.</span></p>
      <p className="text-base text-muted">
        {mine.orders === 1 ? '1 atendimento' : `${mine.orders} atendimentos`}, {formatPrice(mine.cents)} de consumo.
        {mine.pending > 0 && ` Mais ${formatPrice(mine.pending)} quando as mesas abertas pagarem.`}
        {mine.fee > 0 && ` Taxa de serviço das suas mesas pagas: ${formatPrice(mine.fee)}.`}
      </p>
    </section>
  )
}
