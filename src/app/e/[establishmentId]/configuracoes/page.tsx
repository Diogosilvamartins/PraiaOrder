import { notFound } from 'next/navigation'
import { can } from '@/auth/permissions'
import { requireUser } from '@/auth/session'
import { ConfirmButton } from '@/components/confirm-button'
import { DirtyForm } from '@/components/dirty-form'
import { PanelPage } from '@/components/panel'
import { Button, LinkButton, Notice } from '@/components/ui'
import { MESSAGES } from '@/features/messages'
import { hasAccount } from '@/features/online-payment/account'
import { onlineEnabled } from '@/features/online-payment/mercado-pago'
import { openingHours } from '@/features/settings/update'
import { memberContext } from '@/features/team/queries'
import { disconnect, save } from './actions'
import { Hours } from './hours'
import { AutoApprove, MinimumOrder, ServiceFee } from './options'

export default async function Settings({ params, searchParams }: {
  params: Promise<{ establishmentId: string }>; searchParams: Promise<{ m?: string }>
}) {
  const user = await requireUser()
  const place = await memberContext(user.id, (await params).establishmentId)
  if (!can(place.role, 'settings.update')) notFound()
  const { m } = await searchParams
  const hours = await openingHours(user.id, place.id)
  const pix = onlineEnabled() && { connected: await hasAccount(user.id, place.id) }
  return (
    <PanelPage title="Configurações" narrow>
      <Notice message={m === 'invalid' ? 'Confira o prazo, a taxa, os horários e o valor mínimo.' : m ? MESSAGES[m] : undefined} good={m === 'ok' || m === 'mp_ok'} />
      <DirtyForm action={save} className="card space-y-4">
        <input type="hidden" name="establishmentId" value={place.id} />
        <AutoApprove enabled={place.auto_approve_enabled} minutes={place.auto_approve_minutes} />
        <ServiceFee percent={place.service_percent} />
        <Hours enabled={place.hours_enabled} saved={hours} />
        <MinimumOrder enabled={place.min_order_enabled} cents={place.min_order_cents} />
        <Button>Salvar</Button>
      </DirtyForm>
      {pix && (
        <section aria-labelledby="pix" className="card space-y-4">
          <h2 id="pix" className="text-2xl font-bold">Pagamento pelo celular</h2>
          {pix.connected ? (
            <>
              <p>Mercado Pago conectado. O dinheiro cai direto na sua conta, e a comanda fecha sozinha quando estiver paga.</p>
              <form action={disconnect}>
                <input type="hidden" name="establishmentId" value={place.id} />
                <ConfirmButton variant="danger" confirm="Desconectar o Mercado Pago? Os clientes deixam de pagar pelo celular.">Desconectar</ConfirmButton>
              </form>
            </>
          ) : (
            <>
              <p>Conecte a sua conta do Mercado Pago para o cliente pagar com Pix ou cartão sem chamar o garçom. O dinheiro cai direto na sua conta.</p>
              <LinkButton href={`/mercado-pago/conectar?e=${place.id}`}>Conectar Mercado Pago</LinkButton>
            </>
          )}
        </section>
      )}
    </PanelPage>
  )
}
