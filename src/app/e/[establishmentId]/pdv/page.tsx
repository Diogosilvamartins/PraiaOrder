import { can } from '@/auth/permissions'
import { PanelPage } from '@/components/panel'
import { Sheet } from '@/components/sheet'
import { Badge } from '@/components/ui'
import { formatPrice } from '@/features/money'
import { pdv } from '@/features/pdv/pdv'
import { listTabs } from '@/features/service/staff'
import { Pay } from '../comandas/pay'
import { pageContext } from '../page-context'
import { Cash } from './cash'
import { Sale } from './sale'

export default async function Pdv({ params }: { params: Promise<{ establishmentId: string }> }) {
  const { user, place } = await pageContext(params, 'pdv.use')
  const [{ view, cash }, tabs] = await Promise.all([pdv(user.id, place.id), listTabs(user.id, place.id)])
  const due = tabs.filter((t) => t.status === 'open' && t.total > t.paid)
  const total = due.reduce((sum, t) => sum + t.total - t.paid, 0)
  const manager = can(place.role, 'payments.resolve')

  return (
    <PanelPage
      title="PDV" subtitle="Ponto de Venda"
      actions={(
        <Sheet trigger={`Mesas a receber (${due.length}), ${formatPrice(total)}`} title="Mesas e valores a receber" variant={due.length ? 'primary' : 'secondary'}>
          {due.length === 0 ? <p className="text-muted">Nenhuma mesa com conta aberta.</p> : due.map((tab) => (
            <details key={tab.id} className="card">
              <summary className="flex min-h-12 flex-wrap items-center justify-between gap-2">
                <span className="font-bold">{tab.spot} {tab.billRequested && <Badge tone="warn">Pediu a conta</Badge>}</span>
                <strong className="text-xl">{formatPrice(tab.total - tab.paid)}</strong>
              </summary>
              <div className="pt-3"><Pay establishmentId={place.id} tabId={tab.id} spot={tab.spot} paid={tab.paid} due={tab.total - tab.paid} people={tab.people} online={tab} level={view.level} refundDue={tab.refundDue} manager={manager} /></div>
            </details>
          ))}
        </Sheet>
      )}
    >
      {/* No celular, com o caixa aberto, os produtos vêm primeiro: vender é o que se faz o dia todo. */}
      <div className="flex flex-col gap-6">
        <div className={`print:hidden ${cash.open ? 'order-last lg:order-none' : ''}`}><Cash establishmentId={place.id} cash={cash} /></div>
        <Sale canRequest={place.request_cancel} establishmentId={place.id} establishment={place.name} view={view} cashOpen={cash.open !== null} manager={manager} />
      </div>
    </PanelPage>
  )
}
