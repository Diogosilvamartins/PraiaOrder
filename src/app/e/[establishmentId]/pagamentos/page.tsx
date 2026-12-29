import { refundPanel } from '@/features/online-payment/refunds'
import { Refunds } from './refunds'
import { PanelPage } from '@/components/panel'
import { formatPrice } from '@/features/money'
import { LEGACY_GROUPS, type LegacyLine } from '@/features/online-payment/legacy-groups'
import { listCases, listInventory, listMetrics, listRecords, listWatch, type Case } from '@/features/online-payment/resolve'
import { staffFeed } from '@/features/service/staff'
import { pageContext } from '../page-context'
import { Cases } from './cases'
import { Debts } from './debts'
import { ExcessList } from './excess'
import { Alerts, MetricsPanel, OverReservedTabs } from './metrics'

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

/** Só leitura: o que ficou de antes da correção. Sem nada antigo, não aparece. */
function LegacyInventory({ lines }: { lines: LegacyLine[] }) {
  if (lines.length === 0) return null
  return (
    <section aria-labelledby="legacy" className="mt-8 space-y-3">
      <h2 id="legacy" className="text-2xl font-bold">Cobranças antigas</h2>
      <p className="text-muted">De antes da atualização dos pagamentos. Nenhuma é apagada nem encerrada pela idade.</p>
      <ul className="card space-y-2">
        {Object.entries(LEGACY_GROUPS).flatMap(([grp, label]) => lines.filter((line) => line.grp === grp).map((line) => (
          <li key={grp} className="flex flex-wrap justify-between gap-2">
            <span>{label}: {line.quantity}</span><strong>{formatPrice(line.cents)}</strong>
          </li>
        )))}
      </ul>
    </section>
  )
}

export default async function Payments({ params }: { params: Promise<{ establishmentId: string }> }) {
  const { user, place } = await pageContext(params, 'payments.resolve')
  // Em sequência: ler os casos grava a marca de prazo vencido.
  const cases = await listCases(user.id, place.id)
  const { over, decided } = await listWatch(user.id, place.id)
  const { debts, excess } = await listRecords(user.id, place.id)
  const inventory = await listInventory(user.id, place.id)
  const { metrics, over: overReserved } = await listMetrics(user.id, place.id)
  const refunds = await refundPanel(user.id, place.id)
  const feed = await staffFeed(user.id, place.id)
  return (
    <PanelPage title="Pagamentos" subtitle="Cobranças online sem resultado, pendências e valores pagos a mais." narrow>
      <Alerts keys={feed?.alerts ?? []} />
      {refunds && <Refunds panel={refunds} est={place.id} owner={place.role === 'owner'} />}
      <Cases establishmentId={place.id} cases={cases.map(({ createdAt, history, ...item }) => ({ ...item, created: when.format(createdAt), history: history.map(step) }))} decided={decided} />
      <Debts establishmentId={place.id} debts={debts} />
      <ExcessList establishmentId={place.id} excess={excess} over={over} owner={place.role === 'owner'} />
      <OverReservedTabs tabs={overReserved} />
      {metrics && <MetricsPanel metrics={metrics} states={STATES} />}
      <LegacyInventory lines={inventory} />
    </PanelPage>
  )
}
