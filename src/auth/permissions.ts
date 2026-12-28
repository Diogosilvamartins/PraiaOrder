export const ROLES = ['owner', 'manager', 'cashier', 'waiter', 'kitchen', 'bar', 'courier'] as const
export type MemberRole = (typeof ROLES)[number]
export type Action = 'team.manage' | 'settings.update' | 'operation.update' | 'audit.read' | 'menu.manage' | 'spots.manage' | 'floor.work'
  | 'orders.decide' | 'orders.cancel' | 'kitchen.work' | 'bar.work'
  | 'tabs.handle' | 'tabs.undo' | 'pdv.use' | 'orders.view' | 'delivery.work'
  | 'stock.manage' | 'reports.view' | 'payments.resolve'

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
  // A tela Pagamentos. Não é uma área que o dono esconda.
  'payments.resolve': ['owner', 'manager'],
  'delivery.work': ['owner', 'manager', 'cashier', 'waiter', 'courier'],
}

export const can = (role: MemberRole | null, action: Action): boolean =>
  role !== null && ALLOWED[action].includes(role)

/** As áreas do menu que o dono pode esconder de uma função. Início, Configurações e Ajuda ficam sempre. */
export const AREAS = {
  pdv: { label: 'PDV', action: 'pdv.use' },
  pedidos: { label: 'Pedidos', action: 'orders.view' },
  entregas: { label: 'Entregas', action: 'delivery.work' },
  mesas: { label: 'Mesas', action: 'floor.work' },
  comandas: { label: 'Comandas', action: 'tabs.handle' },
  cardapio: { label: 'Cardápio', action: 'menu.manage' },
  estoque: { label: 'Estoque', action: 'stock.manage' },
  usuarios: { label: 'Usuários', action: 'team.manage' },
} as const satisfies Record<string, { label: string; action: Action }>
export type Area = keyof typeof AREAS
export type HiddenAreas = Partial<Record<MemberRole, string[]>>
export type Viewer = { role: MemberRole | null; hidden_areas: HiddenAreas }

const areaOf = (action: Action) => action === 'spots.manage' ? 'mesas' : (Object.keys(AREAS) as Area[]).find((area) => AREAS[area].action === action)

/** O perfil permite e o dono não escondeu a área. É só o que a tela mostra: quem protege os dados é o RLS, por função. */
export const sees = ({ role, hidden_areas }: Viewer, action: Action): boolean => {
  if (!can(role, action)) return false
  const area = areaOf(action)
  return role === 'owner' || !area || !hidden_areas[role!]?.includes(area)
}

/** O dono cuida de todos menos de outro dono, que é do admin da plataforma. O gerente, só de quem está abaixo dele. */
export const canAssign = (actor: MemberRole | null, target: MemberRole): boolean =>
  (actor === 'owner' && target !== 'owner') || (actor === 'manager' && target !== 'owner' && target !== 'manager')

export const ROLE_LABELS: Record<MemberRole, string> = {
  owner: 'Dono', manager: 'Gerente', cashier: 'Caixa', waiter: 'Garçom', kitchen: 'Cozinha', bar: 'Bar', courier: 'Entregador',
}
