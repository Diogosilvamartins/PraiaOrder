import { PanelPage } from '@/components/panel'
import { listCases, listInventory, listWatch, type Case } from '@/features/online-payment/resolve'
import { pageContext } from '../page-context'
import { Cases } from './cases'
import { LegacyInventory, WatchLists } from './watch'

const when = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Bahia' })

const STATES: Record<string, string> = {
  creating: 'Em criação', waiting_pix: 'Aguardando Pix', in_review: 'Em análise', uncertain: 'Sem resposta', approved: 'Paga',
  refused: 'Recusada', cancelled: 'Cancelada', expired: 'Vencida', not_sent: 'Não enviada', not_charged: 'Não cobrada',
  refunded: 'Estornada', partially_refunded: 'Estornada em parte', disputed: 'Contestada', dispute_closed: 'Contestação concluída, resultado a conferir',
}
const ORIGINS: Record<string, string> = { send: 'no envio', screen: 'por uma tela aberta', on_demand: 'em "Conciliar agora"', manual: 'por decisão' }

/** Uma linha do histórico, sem código interno nem dado do pagamento. */
function step({ from, to, origin, reason, at }: Case['history'][number]) {
  const what = reason === 'deadline' && from === to ? 'Marcada para resolver: prazo vencido'
    : reason === 'reverted' ? 'Decisão revertida'
    : reason === 'dispute_unmatched' ? 'Marcada para resolver: contestação a conferir'
    : reason === 'account_unavailable' ? 'Marcada para resolver: conta do Mercado Pago não conectada' : STATES[to ?? ''] ?? 'Atualizada'
  return { at: when.format(new Date(at)), text: `${what}${ORIGINS[origin] && reason !== 'reverted' ? `, ${ORIGINS[origin]}` : ''}.` }
}

export default async function Payments({ params }: { params: Promise<{ establishmentId: string }> }) {
  const { user, place } = await pageContext(params, 'payments.resolve')
  // Em sequência: ler os casos grava a marca de prazo vencido.
  const cases = await listCases(user.id, place.id)
  const { debts, excess, over, decided } = await listWatch(user.id, place.id)
  const inventory = await listInventory(user.id, place.id)
  return (
    <PanelPage title="Pagamentos" subtitle="Cobranças online sem resultado. O valor fica reservado até resolver." narrow>
      <Cases establishmentId={place.id} cases={cases.map(({ createdAt, history, ...item }) => ({ ...item, created: when.format(createdAt), history: history.map(step) }))} decided={decided} />
      <WatchLists debts={debts} excess={excess} over={over} />
      <LegacyInventory lines={inventory} />
    </PanelPage>
  )
}
