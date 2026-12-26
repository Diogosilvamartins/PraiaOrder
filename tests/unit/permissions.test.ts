import { describe, expect, it } from 'vitest'
import { can, canAssign, ROLES } from '@/auth/permissions'

describe('permissões', () => {
  it('sem vínculo não pode nada', () => {
    for (const a of ['team.manage', 'settings.update', 'audit.read'] as const) expect(can(null, a)).toBe(false)
  })
  it('dono e gerente abrem Usuários; Configurações é só do dono', () => {
    for (const r of ROLES) {
      expect(can(r, 'team.manage')).toBe(r === 'owner' || r === 'manager')
      expect(can(r, 'settings.update')).toBe(r === 'owner')
    }
  })
  it('dono e gerente leem a auditoria', () => {
    expect(ROLES.filter((r) => can(r, 'audit.read'))).toEqual(['owner', 'manager'])
  })
  it('quem decide pedido e quem trabalha em cada estação', () => {
    expect(ROLES.filter((r) => can(r, 'orders.decide'))).toEqual(['owner', 'manager', 'waiter'])
    expect(ROLES.filter((r) => can(r, 'kitchen.work'))).toEqual(['owner', 'manager', 'kitchen'])
    expect(ROLES.filter((r) => can(r, 'bar.work'))).toEqual(['owner', 'manager', 'bar'])
  })
  it('quem recebe dinheiro e quem pode desfazer', () => {
    expect(ROLES.filter((r) => can(r, 'tabs.handle'))).toEqual(['owner', 'manager', 'cashier', 'waiter'])
    expect(ROLES.filter((r) => can(r, 'tabs.undo'))).toEqual(['owner', 'manager'])
    expect(ROLES.filter((r) => can(r, 'pdv.use'))).toEqual(['owner', 'manager', 'cashier'])
  })
  it('ninguém cria alguém do próprio nível ou acima', () => {
    expect(canAssign('owner', 'waiter')).toBe(true)
    expect(canAssign('owner', 'owner')).toBe(false)
    expect(ROLES.filter((r) => canAssign('manager', r))).toEqual(['cashier', 'waiter', 'kitchen', 'bar'])
    expect(ROLES.filter((r) => canAssign('waiter', r))).toEqual([])
    expect(canAssign(null, 'bar')).toBe(false)
  })
})
