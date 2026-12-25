export const ROLES = ['owner', 'manager', 'cashier', 'waiter', 'kitchen', 'bar'] as const
export type MemberRole = (typeof ROLES)[number]
export type Action = 'team.manage' | 'settings.update' | 'audit.read' | 'menu.manage' | 'spots.manage'
  | 'orders.decide' | 'orders.cancel' | 'kitchen.work' | 'bar.work'
  | 'tabs.handle' | 'tabs.undo'

// Espelha as políticas do banco (db/migrations). Quem decide de fato é o RLS.
const ALLOWED: Record<Action, readonly MemberRole[]> = {
  'team.manage': ['owner'],
  'settings.update': ['owner'],
  'audit.read': ['owner', 'manager'],
  'menu.manage': ['owner', 'manager'],
  'spots.manage': ['owner', 'manager'],
  'orders.decide': ['owner', 'manager', 'waiter'],
  'orders.cancel': ['owner', 'manager'],
  'kitchen.work': ['owner', 'manager', 'kitchen'],
  'bar.work': ['owner', 'manager', 'bar'],
  'tabs.handle': ['owner', 'manager', 'cashier', 'waiter'],
  'tabs.undo': ['owner', 'manager'],
}

export const can = (role: MemberRole | null, action: Action): boolean =>
  role !== null && ALLOWED[action].includes(role)

/** O login de um dono é criado só pelo admin da plataforma. */
export const canAssign = (actor: MemberRole, target: MemberRole): boolean =>
  actor === 'owner' && target !== 'owner'

export const ROLE_LABELS: Record<MemberRole, string> = {
  owner: 'Dono', manager: 'Gerente', cashier: 'Caixa', waiter: 'Garçom', kitchen: 'Cozinha', bar: 'Bar',
}
