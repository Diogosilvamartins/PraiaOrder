import { describe, expect, it } from 'vitest'
import { addDays, isDay, today } from '@/features/day'
import { columnsOf, periodOf, totals } from '@/features/reports/period'
import { isExpired, isLow, parseAmount, unitCost } from '@/features/stock/level'

describe('período do relatório', () => {
  it('o dia vira à meia-noite da Bahia', () => {
    expect(today(new Date('2026-12-26T02:59:00Z'))).toBe('2026-12-25')
    expect(today(new Date('2026-12-26T03:00:00Z'))).toBe('2026-12-26')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect([isDay('2026-02-28'), isDay('2026-02-30'), isDay('x'), isDay(undefined)]).toEqual([true, false, false, false])
  })
  it('lê do endereço e ignora data errada', () => {
    const now = '2026-12-25', week = { from: '2026-12-19', to: now }
    expect(periodOf({}, now)).toEqual({ id: '7d', ...week })
    expect(periodOf({ periodo: 'hoje' }, now)).toEqual({ id: 'hoje', from: now, to: now })
    expect(periodOf({ periodo: 'mes' }, now)).toEqual({ id: 'mes', from: '2026-12-01', to: now })
    expect(periodOf({ periodo: 'outro', de: '2026-01-02', ate: '2026-01-05' }, now)).toEqual({ id: 'outro', from: '2026-01-02', to: '2026-01-05' })
    for (const [de, ate] of [['2026-02-30', now], [now, '2026-01-01'], ['2020-01-01', now]]) expect(periodOf({ periodo: 'outro', de, ate }, now)).toEqual({ id: 'outro', ...week })
  })
  it('mostra os dias sem venda e junta por mês quando o período é longo', () => {
    const sale = (day: string) => ({ day, orders: 1, revenue: 1000, cost: 300 })
    const week = columnsOf([sale('2026-12-24')], { from: '2026-12-19', to: '2026-12-25' })
    expect(week.map((c) => c.revenue)).toEqual([0, 0, 0, 0, 0, 1000, 0])
    const year = columnsOf([sale('2026-01-05'), sale('2026-01-20'), sale('2026-12-24')], { from: '2026-01-01', to: '2026-12-25' })
    expect(year).toHaveLength(12)
    expect(year[0]).toMatchObject({ label: '01/26', orders: 2, revenue: 2000, cost: 600 })
  })
  it('margem some sem receita', () => {
    expect(totals([])).toEqual({ revenue: 0, cost: 0, profit: 0, margin: null })
    expect(totals([{ revenue: 1000, cost: 300 }])).toMatchObject({ profit: 700, margin: 70 })
  })
})

describe('nível do estoque', () => {
  it('avisa no mínimo e quando acaba, e não avisa o que não é controlado', () => {
    expect([isLow({ stock: null, min: 5 }), isLow({ stock: 5, min: 5 }), isLow({ stock: 5.1, min: 5 }), isLow({ stock: 0, min: 0 })]).toEqual([false, true, false, true])
  })
  it('vence no dia seguinte ao da validade', () => {
    expect([isExpired({ expires: '2026-12-25' }, '2026-12-25'), isExpired({ expires: '2026-12-24' }, '2026-12-25'), isExpired({ expires: null }, '2026-12-25')]).toEqual([false, true, false])
  })
  it('lê a quantidade e calcula o custo pelo total pago', () => {
    expect(['2,5', '0', '0.250', '1,2345', '-1', ''].map(parseAmount)).toEqual([2.5, 0, 0.25, null, null, null])
    expect([unitCost(21_000, 5), unitCost(1_000, 3_000), unitCost(null, 5), unitCost(100, 0)]).toEqual([4200, 0.33, null, null])
  })
})
