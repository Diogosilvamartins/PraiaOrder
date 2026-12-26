export const ROLES = ['owner', 'manager', 'cashier', 'waiter', 'kitchen', 'bar', 'courier'] as const
export type MemberRole = (typeof ROLES)[number]
export type Action = 'team.manage' | 'settings.update' | 'operation.update' | 'audit.read' | 'menu.manage' | 'spots.manage' | 'floor.work'
  | 'orders.decide' | 'orders.cancel' | 'kitchen.work' | 'bar.work'
  | 'tabs.handle' | 'tabs.undo' | 'pdv.use' | 'orders.view' | 'delivery.work'
  | 'stock.manage' | 'reports.view'

// Espelha as políticas do banco (db/migrations). Quem decide de fato é o RLS.
const ALLOWED: Record<Action, readonly MemberRole[]> = {
  'team.manage': ['owner', 'manager'],
  'settings.update': ['owner'],
  // Só as abas Operação e Delivery das Configurações.
  'operation.update': ['owner', 'manager'],
  'audit.read': ['owner', 'manager'],
  'menu.manage': ['owner', 'manager'],
  'spots.manage': ['owner', 'manager'],
  'floor.work': ['owner', 'manager', 'cashier', 'waiter'],
  'orders.decide': ['owner', 'manager', 'waiter'],
  'orders.cancel': ['owner', 'manager'],
  'kitchen.work': ['owner', 'manager', 'kitchen'],
  'bar.work': ['owner', 'manager', 'bar'],
  'tabs.handle': ['owner', 'manager', 'cashier', 'waiter'],
  'tabs.undo': ['owner', 'manager'],
  'pdv.use': ['owner', 'manager', 'cashier'],
  'orders.view': ['owner', 'manager', 'cashier', 'waiter', 'kitchen', 'bar'],
  'stock.manage': ['owner', 'manager'],
  'reports.view': ['owner', 'manager'],
  'delivery.work': ['owner', 'manager', 'cashier', 'waiter', 'courier'],
}

export const can = (role: MemberRole | null, action: Action): boolean =>
  role !== null && ALLOWED[action].includes(role)

/** O dono cuida de todos menos de outro dono, que é do admin da plataforma. O gerente, só de quem está abaixo dele. */
export const canAssign = (actor: MemberRole | null, target: MemberRole): boolean =>
  (actor === 'owner' && target !== 'owner') || (actor === 'manager' && target !== 'owner' && target !== 'manager')

export const ROLE_LABELS: Record<MemberRole, string> = {
  owner: 'Dono', manager: 'Gerente', cashier: 'Caixa', waiter: 'Garçom', kitchen: 'Cozinha', bar: 'Bar', courier: 'Entregador',
}
