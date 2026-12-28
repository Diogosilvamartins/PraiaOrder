import { can } from '@/auth/permissions'
import { ActionButton } from '@/components/action-button'
import { CopyButton } from '@/components/copy-button'
import { PanelPage } from '@/components/panel'
import { ReasonButton } from '@/components/reason-button'
import { Sheet } from '@/components/sheet'
import { Badge, Empty } from '@/components/ui'
import { formatPrice } from '@/features/money'
import { saleView } from '@/features/pdv/pdv'
import { pixKey } from '@/features/profile/profile'
import { listTabs, type Tab } from '@/features/service/staff'
import { pageContext } from '../page-context'
import { Pay } from './pay'
import { Release } from './release'
import { Split } from './split'

const METHOD = { cash: 'Dinheiro', card: 'Cartão', pix: 'Pix' }

export default async function Tabs({ params }: { params: Promise<{ establishmentId: string }> }) {
  const { user, place } = await pageContext(params, 'tabs.handle')
  // O nível de proteção vem da leitura do PDV, que os mesmos perfis podem fazer.
  const [tabs, key, { level }] = await Promise.all([listTabs(user.id, place.id), pixKey(user.id, place.id), saleView(user.id, place.id)])
  const open = tabs.filter((t) => t.status === 'open')
  // Encerrada com pendência não é conta paga, e fica à parte.
  const owing = tabs.filter((t) => t.status === 'closed' && (t.debt ?? 0) > 0)
  const closed = tabs.filter((t) => t.status === 'closed' && !t.debt)
  const undo = can(place.role, 'tabs.undo')
  const manager = can(place.role, 'payments.resolve')

  const details = (tab: Tab) => (
    <details>
      <summary className="flex min-h-12 cursor-pointer items-center font-bold text-brand">Ver itens e recebimentos</summary>
      <ul className="divide-y divide-line border-y border-line">
        {tab.items.map((item, i) => (
          <li key={i} className="flex justify-between gap-3 py-2"><span>{item.quantity}x {item.name}</span><span>{formatPrice(item.cents)}</span></li>
        ))}
      </ul>
      <ul className="space-y-2 pt-2">
        {tab.payments.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-2">
            <span>{METHOD[p.method]} {formatPrice(p.cents)}{p.payer ? ` de ${p.payer}` : ''}{p.received && p.received > p.cents ? `, troco ${formatPrice(p.received - p.cents)}` : ''}{p.online ? ', pelo celular do cliente' : p.by ? `, com ${p.by}` : ''}</span>
            {undo && !p.online && tab.status === 'open' && (
              <ReasonButton establishmentId={place.id} body={{ kind: 'void', id: p.id }} question={`Desfazer o recebimento de ${formatPrice(p.cents)}?`}>Desfazer</ReasonButton>
            )}
          </li>
        ))}
      </ul>
      {!undo && tab.status === 'open' && tab.payments.some((p) => !p.online) && (
        <p className="pt-2 text-base text-muted">Para desfazer um recebimento, chame o dono ou gerente.</p>
      )}
    </details>
  )

  return (
    <PanelPage title="Comandas" subtitle="Uma por mesa, até a conta ser paga">
      {key && open.length > 0 && (
        <p className="card flex flex-wrap items-center justify-between gap-3">
          <span className="min-w-0 break-all">Chave Pix para receber: <strong>{key}</strong></span>
          <CopyButton text={key}>Copiar chave</CopyButton>
        </p>
      )}
      {open.length === 0 ? (
        <Empty title="Nenhuma comanda aberta"><p>A comanda abre sozinha no primeiro pedido de cada mesa.</p></Empty>
      ) : (
        <ul className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
          {open.map((tab) => (
            <li key={tab.id} aria-label={`Comanda de ${tab.spot}`} className={`card space-y-3 ${tab.billRequested ? 'border-2 border-warn!' : ''}`}>
              <p className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-display text-xl font-bold">{tab.spot}</span>
                {tab.billRequested && <Badge tone="warn">Pediu a conta</Badge>}
              </p>
              <p className="text-muted">Desde {tab.opened}. Pedidos {formatPrice(tab.subtotal)}{tab.service > 0 ? `, serviço ${formatPrice(tab.service)}` : ''}{tab.paid > 0 ? `, já pago ${formatPrice(tab.paid)}` : ''}.</p>
              <p className="text-3xl font-bold">{tab.paid > tab.total ? `Devolver ${formatPrice(tab.paid - tab.total)}` : `Falta ${formatPrice(tab.total - tab.paid)}`}</p>
              {tab.people.filter((p) => p.cashFor !== null).map((p) => (
                <p key={p.id} className="rounded-control bg-warn-soft p-3 font-semibold text-warn">
                  {p.name} vai pagar {p.wants ? `${formatPrice(p.wants)} ` : ''}em dinheiro{p.cashFor! > 0 ? `. Leve troco para ${formatPrice(p.cashFor!)}` : ', sem troco'}.
                </p>
              ))}
              {tab.people.filter((p) => p.card).map((p) => (
                <p key={p.id} className="rounded-control bg-warn-soft p-3 font-semibold text-warn">{p.name} vai pagar {p.wants ? `${formatPrice(p.wants)} ` : ''}no cartão. Leve a maquininha.</p>
              ))}
              {tab.total > tab.paid
                ? <Pay establishmentId={place.id} tabId={tab.id} spot={tab.spot} paid={tab.paid} due={tab.total - tab.paid} people={tab.people} online={tab} level={level} refundDue={tab.refundDue} manager={manager} />
                : <ActionButton establishmentId={place.id} body={{ kind: 'close', id: tab.id }}>Fechar comanda</ActionButton>}
              {tab.releasable && <Release establishmentId={place.id} tabId={tab.id} spot={tab.spot} cents={tab.total - tab.paid} verifying={tab.reserved > 0} />}
              {(tab.service > 0 || tab.waived) && (
                <ActionButton establishmentId={place.id} variant="secondary" body={{ kind: 'service', id: tab.id, waived: !tab.waived }}>
                  {tab.waived ? 'Cobrar taxa de serviço' : 'Tirar taxa de serviço'}
                </ActionButton>
              )}
              {tab.people.length > 1 && (
                <Sheet trigger="Dividir por pessoa" full keepOpen title={`Dividir ${tab.spot}`} label={`Dividir por pessoa ${tab.spot}`}>
                  <Split key={tab.items.length} establishmentId={place.id} tab={tab} />
                </Sheet>
              )}
              {details(tab)}
            </li>
          ))}
        </ul>
      )}
      {owing.length > 0 && (
        <section aria-labelledby="owing" className="space-y-3">
          <h2 id="owing" className="text-2xl font-bold">Encerradas com pendência</h2>
          <ul className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
            {owing.map((tab) => (
              <li key={tab.id} aria-label={`Pendência de ${tab.spot}`} className="card space-y-2">
                <p className="flex flex-wrap justify-between gap-2"><span className="font-bold">{tab.spot}, {tab.opened}</span><strong>{formatPrice(tab.total)}</strong></p>
                <p><Badge tone="warn">Pendência de {formatPrice(tab.debt!)}</Badge></p>
                {details(tab)}
              </li>
            ))}
          </ul>
        </section>
      )}
      {closed.length > 0 && (
        <section aria-labelledby="paid" className="space-y-3">
          <h2 id="paid" className="text-2xl font-bold">Pagas nas últimas 12 horas</h2>
          <ul className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
            {closed.map((tab) => (
              <li key={tab.id} className="card space-y-2">
                <p className="flex flex-wrap justify-between gap-2"><span className="font-bold">{tab.spot}, {tab.opened}</span><strong>{formatPrice(tab.total)}</strong></p>
                {tab.paid > tab.total && <p className="font-bold text-price">Recebeu a mais. Devolver {formatPrice(tab.paid - tab.total)}.</p>}
                {details(tab)}
                {undo && tab.debt === null && <ActionButton establishmentId={place.id} variant="secondary" body={{ kind: 'reopen', id: tab.id }} confirm={`Reabrir a comanda de ${tab.spot}?`}>Reabrir</ActionButton>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </PanelPage>
  )
}
