import { notFound } from 'next/navigation'
import { after } from 'next/server'
import { PanelPage } from '@/components/panel'
import { LinkButton } from '@/components/ui'
import { reconcile } from '@/features/online-payment/charges'
import { onlineEnabled } from '@/features/online-payment/mercado-pago'
import { checkout } from '@/features/pdv/checkout'
import { pageContext } from '../../../page-context'
import { CounterCheckout } from './counter-checkout'

export default async function CheckoutPage({ params, searchParams }: { searchParams: Promise<{ meio?: string }>; params: Promise<{ establishmentId: string; sale: string }> }) {
  const { user, place } = await pageContext(params, 'pdv.use')
  const { meio } = await searchParams
  const { sale } = await params
  const view = await checkout(user.id, place.id, sale)
  if (!view) notFound()
  if (view.attempt) after(() => reconcile({ establishmentId: place.id }))
  const base = `/e/${place.id}/pdv`
  return (
    <PanelPage title="Checkout" subtitle={`PDV · Pedido ${view.number} · ${view.place}`} narrow>
      <CounterCheckout method={meio} view={view} enabled={onlineEnabled()} establishment={place.name} url={`${base}/checkout/${sale}/pagar`} />
      <div className="print:hidden">
        <LinkButton variant="secondary" href={base}>Voltar ao PDV</LinkButton>
        {!view.paid && <p className="mt-2 text-center text-muted">Voltar mantém o pedido. Retome em Meus checkouts em aberto.</p>}
      </div>
    </PanelPage>
  )
}
