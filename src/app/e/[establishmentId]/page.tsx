import Link from 'next/link'
import { redirect } from 'next/navigation'
import { can, ROLE_LABELS, sees } from '@/auth/permissions'
import { requireUser } from '@/auth/session'
import { Icon } from '@/components/icons'
import { PanelPage } from '@/components/panel'
import { Badge, Notice } from '@/components/ui'
import { getsWelcome } from '@/features/help/modules'
import { Welcome } from '@/features/help/welcome'
import { formatQuantity, UNITS } from '@/features/menu/pricing'
import { formatPrice } from '@/features/money'
import { placeNav } from '@/features/panel/nav'
import { recentOrders, summary, type RecentOrder } from '@/features/panel/summary'
import { STATUS_LABELS, STATUS_TONES } from '@/features/orders/status'
import { MyCommission } from '@/features/reports/mine'
import { Reports, type ReportQuery } from '@/features/reports/reports'
import { lowStock, type LowItem } from '@/features/stock/manage'
import { memberContext } from '@/features/team/queries'
import { MenuLink, StoreLink } from './menu-link'

/** Aviso no Início quando um insumo chega ao mínimo. */
function LowStock({ items, href }: { items: LowItem[]; href: string }) {
  if (!items.length) return null
  const names = items.slice(0, 4).map((i) => `${i.name} (${formatQuantity(i.stock)} ${UNITS[i.unit]})`).join(', ')
  return (
    <Link href={href} className="flex items-center gap-4 rounded-card border border-warn bg-warn-soft p-4 text-warn">
      <Icon name="alert" className="size-8" />
      <span className="min-w-0 flex-1">
        <strong className="block">{items.length === 1 ? '1 insumo no estoque mínimo' : `${items.length} insumos no estoque mínimo`}</strong>
        <span className="block text-base">{names}{items.length > 4 && ` e mais ${items.length - 4}`}</span>
      </span>
      <Icon name="forward" className="size-5" />
    </Link>
  )
}

function Recent({ orders, href }: { orders: RecentOrder[]; href: string }) {
  return (
    <section aria-labelledby="recent" className="space-y-4">
      <h2 id="recent" className="text-2xl font-bold">Pedidos recentes</h2>
      {orders.length === 0 ? <p className="card text-center text-muted">Nenhum pedido ainda.</p> : (
        <ul className="space-y-3">
          {orders.map((o) => (
            <li key={o.id}>
              <Link href={href} className="card card-link flex flex-wrap items-center gap-x-4 gap-y-2 p-4!">
                <strong className="grid size-12 shrink-0 place-items-center rounded-control bg-brand-soft text-brand"><span className="sr-only">Pedido </span>{o.number}</strong>
                <span className="min-w-0 flex-1 basis-40"><strong className="block">{o.spot}</strong><span className="block truncate text-base text-muted">{o.items}</span></span>
                <span className="flex items-center gap-3"><strong>{formatPrice(o.cents)}</strong><Badge tone={STATUS_TONES[o.status]}>{STATUS_LABELS[o.status]}</Badge></span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export default async function Establishment({ params, searchParams }: { params: Promise<{ establishmentId: string }>; searchParams: Promise<ReportQuery> }) {
  const user = await requireUser()
  const place = await memberContext(user.id, (await params).establishmentId)
  const suspended = place.status === 'suspended'
  // Para quem entrega, a tela inicial é a única que importa.
  if (!suspended && place.role === 'courier' && sees(place, 'delivery.work')) redirect(`/e/${place.id}/entregas`)
  const [data, recent, low] = await Promise.all([
    suspended ? null : summary(user.id, place.id), suspended ? [] : recentOrders(user.id, place.id), !suspended && sees(place, 'stock.manage') ? lowStock(user.id, place.id) : []])
  return (
    <PanelPage title={place.name} subtitle={place.role ? `Seu perfil: ${ROLE_LABELS[place.role]}` : undefined}>
      {!suspended && place.role && getsWelcome(place.role) && <Welcome establishmentId={place.id} role={place.role} hidden={place.hidden_areas} />}
      {suspended && <Notice message="Este estabelecimento está suspenso. Fale com a plataforma." />}
      {data && (
        <>
          <LowStock items={low} href={`/e/${place.id}/estoque`} />
          {place.role === 'waiter' && <MyCommission userId={user.id} establishmentId={place.id} periodo={(await searchParams).periodo} />}
          <dl className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            {([['Pedidos hoje', data.orders, 'orders'], ['Valor pedido hoje', formatPrice(data.total_cents), 'dollar'],
              ['Itens disponíveis', data.products, 'menu'], ['Mesas ativas', data.spots, 'spots']] as const).map(([label, value, icon]) => (
              <div key={label} className="card flex flex-col justify-between gap-3">
                <dt className="flex items-start justify-between gap-2 text-base text-muted">
                  {label}<span className="rounded-control bg-brand-soft p-2 text-brand max-sm:hidden"><Icon name={icon} className="size-5" /></span>
                </dt>
                <dd className="font-display text-3xl font-bold">{value}</dd>
              </div>
            ))}
          </dl>
          <h2 className="text-2xl font-bold">Atalhos</h2>
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {placeNav(place, true).slice(1).map((item) => (
              <li key={item.href}>
                <Link href={item.href} className="card card-link flex min-h-20 items-center gap-4 font-bold">
                  <span className="rounded-control bg-brand p-3 text-white"><Icon name={item.icon} /></span>
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
          {sees(place, 'orders.view') && <Recent orders={recent} href={`/e/${place.id}/pedidos`} />}
          {sees(place, 'menu.manage') && (
            <div className="grid gap-5 lg:grid-cols-2">
              <MenuLink code={place.queue_code} delivery={place.delivery_enabled} />
              <StoreLink slug={place.slug} />
            </div>
          )}
          {can(place.role, 'reports.view') && <Reports userId={user.id} establishmentId={place.id} query={await searchParams} />}
        </>
      )}
    </PanelPage>
  )
}
