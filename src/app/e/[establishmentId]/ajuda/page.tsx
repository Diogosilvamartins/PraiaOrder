import { PanelPage } from '@/components/panel'
import { HelpCenter } from '@/features/help/center'
import { getsWelcome } from '@/features/help/modules'
import { pageContext } from '../page-context'

export default async function Help({ params }: { params: Promise<{ establishmentId: string }> }) {
  const { place } = await pageContext(params)
  return (
    <PanelPage title="Ajuda e treinamento" subtitle="Apresentações curtas, leves até com pouco sinal. Escolha uma e assista.">
      <HelpCenter establishmentId={place.id} viewer={{ role: place.role, hidden_areas: place.hidden_areas }} welcome={getsWelcome(place.role)} />
    </PanelPage>
  )
}
