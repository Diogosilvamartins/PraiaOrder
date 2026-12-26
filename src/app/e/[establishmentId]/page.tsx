import Link from 'next/link'
import { redirect } from 'next/navigation'
import { can, ROLE_LABELS } from '@/auth/permissions'
import { requireUser } from '@/auth/session'
import { Icon } from '@/components/icons'
import { PanelPage } from '@/components/panel'
import { Notice } from '@/components/ui'
import { getsWelcome } from '@/features/help/modules'
import { Welcome } from '@/features/help/welcome'
import { formatQuantity, UNITS } from '@/features/menu/pricing'
import { formatPrice } from '@/features/money'
import { placeNav } from '@/features/panel/nav'
import { summary } from '@/features/panel/summary'
import { Reports, type ReportQuery } from '@/features/reports/reports'
import { lowStock, type LowItem } from '@/features/stock/manage'
import { memberContext } from '@/features/team/queries'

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

export default async function Establishment({ params, searchParams }: { params: Promise<{ establishmentId: string }>; searchParams: Promise<ReportQuery> }) {
  const user = await requireUser()
  const place = await memberContext(user.id, (await params).establishmentId)
  const suspended = place.status === 'suspended'
  // Para quem entrega, a tela inicial é a única que importa.
  if (!suspended && place.role === 'courier') redirect(`/e/${place.id}/entregas`)
  const [data, low] = await Promise.all([
    suspended ? null : summary(user.id, place.id), !suspended && can(place.role, 'stock.manage') ? lowStock(user.id, place.id) : []])
  return (
    <PanelPage title={place.name} subtitle={place.role ? `Seu perfil: ${ROLE_LABELS[place.role]}` : undefined}>
      {!suspended && place.role && getsWelcome(place.role) && <Welcome establishmentId={place.id} role={place.role} />}
      {suspended && <Notice message="Este estabelecimento está suspenso. Fale com a plataforma." />}
      {data && (
        <>
          <LowStock items={low} href={`/e/${place.id}/estoque`} />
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
            {placeNav(place.id, place.role, true).slice(1).map((item) => (
              <li key={item.href}>
                <Link href={item.href} className="card card-link flex min-h-20 items-center gap-4 font-bold">
                  <span className="rounded-control bg-brand p-3 text-white"><Icon name={item.icon} /></span>
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
          {can(place.role, 'reports.view') && <Reports userId={user.id} establishmentId={place.id} query={await searchParams} />}
        </>
      )}
    </PanelPage>
  )
}
