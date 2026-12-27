import 'server-only'
import type { NavItem } from '@/components/sidebar'
import { can, sees, type Viewer } from '@/auth/permissions'
import { isPlatformAdmin, myEstablishments } from '@/features/team/queries'

/** Itens que o perfil pode abrir. Quem decide de fato continua sendo cada página e o RLS. */
export function placeNav(place: Viewer & { id: string }, active: boolean): NavItem[] {
  const { role } = place
  const base = `/e/${place.id}`
  const items: (NavItem & { show: boolean })[] = [
    { href: base, label: 'Início', icon: 'home', show: role !== 'courier', short: true },
    { href: `${base}/pdv`, label: 'PDV', icon: 'register', show: active && sees(place, 'pdv.use'), short: true },
    { href: `${base}/pedidos`, label: 'Pedidos', icon: 'orders', show: active && sees(place, 'orders.view'), short: true },
    { href: `${base}/entregas`, label: 'Entregas', icon: 'delivery', show: active && sees(place, 'delivery.work'), short: true },
    { href: `${base}/mesas`, label: 'Mesas', icon: 'spots', show: active && sees(place, 'floor.work'), short: true },
    { href: `${base}/comandas`, label: 'Comandas', icon: 'tabs', show: active && sees(place, 'tabs.handle'), short: true },
    { href: `${base}/pagamentos`, label: 'Pagamentos', icon: 'money', show: active && sees(place, 'payments.resolve') },
    { href: `${base}/cardapio`, label: 'Cardápio', icon: 'menu', show: active && sees(place, 'menu.manage'), short: true },
    { href: `${base}/estoque`, label: 'Estoque', icon: 'box', show: active && sees(place, 'stock.manage') },
    { href: `${base}/usuarios`, label: 'Usuários', icon: 'team', show: active && sees(place, 'team.manage') },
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
