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
      expect(can(r, 'operation.update')).toBe(r === 'owner' || r === 'manager')
    }
  })
  it('dono e gerente leem a auditoria, o estoque e os relatórios', () => {
    expect(ROLES.filter((r) => can(r, 'stock.manage'))).toEqual(['owner', 'manager'])
    expect(ROLES.filter((r) => can(r, 'reports.view'))).toEqual(['owner', 'manager'])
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
  it('o entregador só trabalha com entregas', () => {
    expect(ROLES.filter((r) => can(r, 'delivery.work'))).toEqual(['owner', 'manager', 'cashier', 'waiter', 'courier'])
    expect(can('courier', 'orders.view')).toBe(false)
    expect(ROLES.filter((r) => !can(r, 'orders.view'))).toEqual(['courier'])
  })
  it('ninguém cria alguém do próprio nível ou acima', () => {
    expect(canAssign('owner', 'waiter')).toBe(true)
    expect(canAssign('owner', 'owner')).toBe(false)
    expect(ROLES.filter((r) => canAssign('manager', r))).toEqual(['cashier', 'waiter', 'kitchen', 'bar', 'courier'])
    expect(ROLES.filter((r) => canAssign('waiter', r))).toEqual([])
    expect(canAssign(null, 'bar')).toBe(false)
  })
})
