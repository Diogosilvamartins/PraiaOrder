import 'server-only'
import type { NavItem } from '@/components/sidebar'
import { can, type MemberRole } from '@/auth/permissions'
import { isPlatformAdmin, myEstablishments } from '@/features/team/queries'

/** Itens que o perfil pode abrir. Quem decide de fato continua sendo cada página e o RLS. */
export function placeNav(id: string, role: MemberRole | null, active: boolean): NavItem[] {
  const base = `/e/${id}`
  const items: (NavItem & { show: boolean })[] = [
    { href: base, label: 'Início', icon: 'home', show: role !== 'courier', short: true },
    { href: `${base}/pdv`, label: 'PDV', icon: 'register', show: active && can(role, 'pdv.use'), short: true },
    { href: `${base}/pedidos`, label: 'Pedidos', icon: 'orders', show: active && can(role, 'orders.view'), short: true },
    { href: `${base}/entregas`, label: 'Entregas', icon: 'delivery', show: active && can(role, 'delivery.work'), short: true },
    { href: `${base}/mesas`, label: 'Mesas', icon: 'spots', show: active && can(role, 'floor.work'), short: true },
    { href: `${base}/comandas`, label: 'Comandas', icon: 'tabs', show: active && can(role, 'tabs.handle'), short: true },
    { href: `${base}/cardapio`, label: 'Cardápio', icon: 'menu', show: active && can(role, 'menu.manage'), short: true },
    { href: `${base}/estoque`, label: 'Estoque', icon: 'box', show: active && can(role, 'stock.manage') },
    { href: `${base}/usuarios`, label: 'Usuários', icon: 'team', show: active && can(role, 'team.manage') },
    { href: `${base}/configuracoes`, label: 'Configurações', icon: 'settings', show: active && can(role, 'operation.update') },
    { href: `${base}/ajuda`, label: 'Ajuda e treinamento', icon: 'help', show: active },
  ]
  return items.filter((i) => i.show).map(({ href, label, icon, short }) => ({ href, label, icon, short }))
}

export async function accountNav(userId: string): Promise<NavItem[]> {
  const [places, admin] = await Promise.all([myEstablishments(userId), isPlatformAdmin(userId)])
  return [
    ...(places.length || !admin ? [{ href: '/', label: places.length > 1 ? 'Estabelecimentos' : 'Meu estabelecimento', icon: 'home' as const }] : []),
    ...(admin ? [{ href: '/plataforma', label: 'Plataforma', icon: 'place' as const }] : []),
    { href: '/senha', label: 'Trocar senha', icon: 'key' as const },
  ]
}
