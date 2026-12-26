import { addDays, isDay, monthName, shortDay, weekDay } from '@/features/day'
import type { Report } from './types'

export const PERIODS = { hoje: 'Hoje', '7d': '7 dias', mes: 'Este mês', outro: 'Escolher datas' } as const
export type PeriodId = keyof typeof PERIODS
export type Period = { id: PeriodId; from: string; to: string }
const MAX_DAYS = 366

/** Do endereço da página. Data que não existe ou fora de ordem cai nos últimos 7 dias. */
export function periodOf(query: { periodo?: string; de?: string; ate?: string }, today: string): Period {
  const week = { from: addDays(today, -6), to: today }
  if (query.periodo === 'hoje') return { id: 'hoje', from: today, to: today }
  if (query.periodo === 'mes') return { id: 'mes', from: `${today.slice(0, 8)}01`, to: today }
  if (query.periodo === 'outro') {
    const valid = isDay(query.de) && isDay(query.ate) && query.de <= query.ate && addDays(query.de, MAX_DAYS) >= query.ate
    return { id: 'outro', ...(valid ? { from: query.de!, to: query.ate! } : week) }
  }
  return { id: '7d', ...week }
}

export type Column = { key: string; label: string; title: string; orders: number; revenue: number; cost: number }

/** Uma coluna por dia, também nos dias sem venda; acima de dois meses, uma por mês. */
export function columnsOf(days: Report['days'], { from, to }: Pick<Period, 'from' | 'to'>): Column[] {
  const byMonth = addDays(from, 62) < to
  const columns = new Map<string, Column>()
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const key = byMonth ? day.slice(0, 7) : day
    if (!columns.has(key)) columns.set(key, { key, label: byMonth ? `${day.slice(5, 7)}/${day.slice(2, 4)}` : shortDay(day), title: byMonth ? monthName(day) : weekDay(day), orders: 0, revenue: 0, cost: 0 })
  }
  for (const d of days) {
    const column = columns.get(byMonth ? d.day.slice(0, 7) : d.day)
    if (column) { column.orders += d.orders; column.revenue += d.revenue; column.cost += d.cost }
  }
  return [...columns.values()]
}

export function totals(rows: { revenue: number; cost: number }[]) {
  const revenue = rows.reduce((t, r) => t + r.revenue, 0), cost = rows.reduce((t, r) => t + r.cost, 0)
  return { revenue, cost, profit: revenue - cost, margin: revenue ? (revenue - cost) / revenue * 100 : null }
}
