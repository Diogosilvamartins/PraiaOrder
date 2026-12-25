import { notFound } from 'next/navigation'
import { can } from '@/auth/permissions'
import { requireUser } from '@/auth/session'
import { ConfirmButton } from '@/components/confirm-button'
import { DirtyForm } from '@/components/dirty-form'
import { PanelPage } from '@/components/panel'
import { Button, Field, LinkButton, Notice, Select } from '@/components/ui'
import { MESSAGES } from '@/features/messages'
import { hasAccount } from '@/features/online-payment/account'
import { onlineEnabled } from '@/features/online-payment/mercado-pago'
import { memberContext } from '@/features/team/queries'
import { disconnect, save } from './actions'

export default async function Settings({ params, searchParams }: {
  params: Promise<{ establishmentId: string }>; searchParams: Promise<{ m?: string }>
}) {
  const user = await requireUser()
  const place = await memberContext(user.id, (await params).establishmentId)
  if (!can(place.role, 'settings.update')) notFound()
  const { m } = await searchParams
  const pix = onlineEnabled() && { connected: await hasAccount(user.id, place.id) }
  return (
    <PanelPage title="Configurações" narrow>
      <Notice message={m === 'invalid' ? 'O prazo vai de 1 a 60 minutos.' : m ? MESSAGES[m] : undefined} good={m === 'ok' || m === 'mp_ok'} />
      <DirtyForm action={save} className="card space-y-4">
        <input type="hidden" name="establishmentId" value={place.id} />
        <label className="flex min-h-12 items-center gap-3 font-semibold">
          <input className="size-7 accent-brand" type="checkbox" name="enabled" defaultChecked={place.auto_approve_enabled} />
          Aprovar pedidos automaticamente
        </label>
        <Field label="Prazo em minutos" name="minutes" type="number" min={1} max={60} defaultValue={place.auto_approve_minutes} required />
        <Select label="Taxa de serviço (o cliente pode pedir para tirar)" name="servicePercent" defaultValue={place.service_percent}>
          {[...new Set([0, 5, 8, 10, 12, 15, place.service_percent])].sort((a, b) => a - b).map((p) => <option key={p} value={p}>{p === 0 ? 'Sem taxa' : `${p}%`}</option>)}
        </Select>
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
