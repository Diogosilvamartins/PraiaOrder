import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ROLES } from '@/auth/permissions'
import { clock, durationMs, sceneAt } from '@/features/help/clock'
import type { Viewer } from '@/auth/permissions'
import { getsWelcome, HELP_MODULES, helpFor } from '@/features/help/modules'

const all = (role: Viewer['role']) => helpFor({ role, hidden_areas: {} })
const ids = (role: Viewer['role']) => all(role).map((m) => m.module.id)

describe('ajuda e treinamento', () => {
  it('mostra a cada perfil só o que ele usa, com a tela que ele pode abrir', () => {
    expect(ids('owner')).toEqual(HELP_MODULES.map((m) => m.id))
    expect(ids('waiter')).toEqual(['salao', 'atendimento', 'comandas', 'entregas'])
    expect(ids('cashier')).toEqual(['salao', 'comandas', 'entregas', 'pdv'])
    expect(ids('kitchen')).toEqual(['preparo'])
    expect(all('bar').map((m) => m.target.path)).toEqual(['pedidos'])
    expect(ids('courier')).toEqual(['entregas'])
    expect(ids(null)).toEqual([])
    expect(ROLES.every((role) => ids(role).length > 0)).toBe(true)
  })
  it('só leva a telas que existem', () => {
    for (const { path } of HELP_MODULES.flatMap((m) => m.targets)) {
      expect(existsSync(`src/app/e/[establishmentId]/${path}/page.tsx`), path).toBe(true)
    }
  })
  it('abre sozinha só para dono e gerente', () => {
    expect(ROLES.filter(getsWelcome)).toEqual(['owner', 'manager'])
  })
  it('cada módulo tem menos de um minuto', () => {
    expect(HELP_MODULES.every((m) => durationMs(m.scenes.length) < 60_000)).toBe(true)
  })
  it('troca de cena a cada 6 segundos e para na última', () => {
    expect([0, 5999, 6000, 99_000].map((ms) => sceneAt(ms, 3))).toEqual([0, 0, 1, 2])
    expect([0, 6000, 72_000].map(clock)).toEqual(['0:00', '0:06', '1:12'])
  })
})
