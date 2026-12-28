import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { everyMinutes, minutesBetween } from '@/features/online-payment/schedule'

type Schedule = { path: string; schedule: string; requestMethod?: string }
type VercelConfig = { regions?: string[]; schedules?: Record<string, Schedule>; crons?: Schedule[] }

/** Vercel Schedules no Hobby: intervalo mínimo e execuções por mês, somando todos os projetos da equipe. */
const PLAN = { minMinutes: 15, runsPerMonth: 5000 }

const conciliation = (config: VercelConfig) =>
  [...Object.values(config.schedules ?? {}), ...(config.crons ?? [])].filter((s) => s.path === '/mercado-pago/conciliar')
/** Execuções num mês de 31 dias. */
const runsPerMonth = (s: Schedule) => (31 * 24 * 60) / (minutesBetween(s.schedule) ?? 0)

/** O que a configuração tem de errado para o plano escolhido. */
function problems(config: VercelConfig): string[] {
  const found = conciliation(config)
  const total = found.reduce((sum, s) => sum + runsPerMonth(s), 0)
  return [
    ...(found.length === 1 ? [] : ['quantidade']),
    ...(found.every((s) => (minutesBetween(s.schedule) ?? 0) >= PLAN.minMinutes) ? [] : ['frequência']),
    ...(total < PLAN.runsPerMonth ? [] : ['teto mensal']),
  ]
}

const every = (schedule: string): Schedule => ({ path: '/mercado-pago/conciliar', schedule })

describe('D10: agendamento da conciliação', () => {
  let config: VercelConfig
  let found: Schedule[]
  beforeAll(() => {
    config = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'))
    found = conciliation(config)
  })
  it('D10, cenário: a configuração da Vercel é a que foi lida', () => {
    expect(config.regions).toEqual(['gru1'])
  })
  it('D10: existe 1 agendamento de conciliação', () => {
    expect(found).toHaveLength(1)
  })
  it('é o `conciliar-pagamentos`, por GET, a cada 15 min, dentro dos limites do plano', () => {
    expect(config.schedules).toEqual({
      'conciliar-pagamentos': { path: '/mercado-pago/conciliar', schedule: '*/15 * * * *', requestMethod: 'GET' },
    })
    expect(config.crons).toBeUndefined()
    expect(runsPerMonth(found[0])).toBe(2976)
    expect(problems(config)).toEqual([])
  })
  it('a regra recusa 2 agendamentos, frequência acima do plano e teto estourado', () => {
    expect(problems({ schedules: { a: every('*/15 * * * *'), b: every('*/15 * * * *') } })).toEqual(['quantidade', 'teto mensal'])
    expect(problems({ schedules: { a: every('*/15 * * * *') }, crons: [every('0 3 * * *')] })).toEqual(['quantidade'])
    expect(problems({ schedules: { a: every('*/5 * * * *') } })).toEqual(['frequência', 'teto mensal'])
    expect(problems({})).toEqual(['quantidade'])
  })
})

describe('frequência informada em cada execução', () => {
  it.each([
    ['*/15 * * * *', 15], ['*/5 * * * *', 5], ['* * * * *', 1], ['30 * * * *', 60], ['0 3 * * *', 1440],
    ['0 3 * * 1', null], ['*/5 3 * * *', null], ['1,31 * * * *', null],
  ])('`%s` são %s min', (cron, minutes) => {
    expect(minutesBetween(cron)).toBe(minutes)
  })
  it('vem do `vercel.json`, a não ser que outro agendador informe a dele', () => {
    expect(everyMinutes()).toBe(15)
    expect(everyMinutes(5)).toBe(5)
  })
})
