import { ROLE_LABELS } from '@/auth/permissions'
import { requireUser } from '@/auth/session'
import { PanelPage } from '@/components/panel'
import { Notice } from '@/components/ui'
import { formatPrice } from '@/features/money'
import { summary } from '@/features/panel/summary'
import { memberContext } from '@/features/team/queries'

export default async function Establishment({ params }: { params: Promise<{ establishmentId: string }> }) {
  const user = await requireUser()
  const place = await memberContext(user.id, (await params).establishmentId)
  const suspended = place.status === 'suspended'
  const data = suspended ? null : await summary(user.id, place.id)
  return (
    <PanelPage title={place.name} subtitle={place.role ? `Seu perfil: ${ROLE_LABELS[place.role]}` : undefined}>
      {suspended && <Notice message="Este estabelecimento está suspenso. Fale com a plataforma." />}
      {data && (
        <dl className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[['Pedidos hoje', data.orders], ['Valor pedido hoje', formatPrice(data.total_cents)],
            ['Itens disponíveis', data.products], ['Mesas e guarda-sóis ativos', data.spots]].map(([label, value]) => (
            <div key={label} className="card">
              <dt className="text-[#4b5563]">{label}</dt>
              <dd className="font-(family-name:--font-display) text-3xl font-bold">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </PanelPage>
  )
}
