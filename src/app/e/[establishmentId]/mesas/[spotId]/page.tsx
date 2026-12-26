import { notFound } from 'next/navigation'
import { PanelPage } from '@/components/panel'
import { LinkButton } from '@/components/ui'
import { saleView } from '@/features/pdv/pdv'
import { pageContext } from '../../page-context'
import { Sale } from '../../pdv/sale'

/** Pedido de quem não usa o celular: a equipe escolhe e o pedido vai para o preparo, na conta da mesa. */
export default async function TableOrder({ params }: { params: Promise<{ establishmentId: string; spotId: string }> }) {
  const { user, place } = await pageContext(params, 'floor.work')
  const { spotId } = await params
  const view = await saleView(user.id, place.id)
  const spot = view.spots.find((s) => s.id === spotId)
  if (!spot) notFound()
  return (
    <PanelPage
      title={spot.name} subtitle={`${spot.sector}. O pedido vai direto para o preparo.`}
      actions={<LinkButton variant="secondary" href={`/e/${place.id}/mesas`}>Voltar às mesas</LinkButton>}
    >
      <Sale key={spot.id} establishmentId={place.id} establishment={place.name} view={view} cashOpen={false} table={spot.id} />
    </PanelPage>
  )
}
