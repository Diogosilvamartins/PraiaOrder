import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

type Schedule = { path: string; schedule: string }
type VercelConfig = { regions?: string[]; schedules?: Record<string, Schedule>; crons?: Schedule[] }

describe('D10: agendamento da conciliação', () => {
  let config: VercelConfig
  let found: Schedule[]
  beforeAll(() => {
    config = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'))
    found = [...Object.values(config.schedules ?? {}), ...(config.crons ?? [])].filter((s) => s.path === '/mercado-pago/conciliar')
  })
  it('D10, cenário: a configuração da Vercel é a que foi lida', () => {
    expect(config.regions).toEqual(['gru1'])
  })
  it.fails('D10 [converte na Fase 11]: existe 1 agendamento de conciliação', () => {
    expect(found).toHaveLength(1)
  })
})
