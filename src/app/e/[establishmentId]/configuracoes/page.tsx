import Link from 'next/link'
import { ConfirmButton } from '@/components/confirm-button'
import { DirtyForm } from '@/components/dirty-form'
import { PanelPage } from '@/components/panel'
import { SubNav } from '@/components/sub-nav'
import { Button, Field, LinkButton, Notice, TextArea } from '@/components/ui'
import { can } from '@/auth/permissions'
import { MESSAGES } from '@/features/messages'
import { hasAccount } from '@/features/online-payment/account'
import { onlineEnabled } from '@/features/online-payment/mercado-pago'
import { profile } from '@/features/profile/profile'
import { openingHours } from '@/features/settings/update'
import { MenuLink } from '../menu-link'
import { pageContext } from '../page-context'
import { disconnect, saveDelivery, saveOperation, saveProfile } from './actions'
import { DeliveryOptions } from './delivery'
import { Hours } from './hours'
import { ImageField } from './image-field'
import { Masked } from './masked'
import { AcceptingOrders, AutoApprove, CallsToWaiter, PrepTime, ServiceFee } from './options'

const TABS = { identidade: 'Identidade', endereco: 'Fiscal e endereço', operacao: 'Operação', delivery: 'Delivery', pagamentos: 'Pagamentos' }
type Tab = keyof typeof TABS
/** As abas que o gerente também abre. */
const SHARED: Tab[] = ['operacao', 'delivery']

export default async function Settings({ params, searchParams }: {
  params: Promise<{ establishmentId: string }>; searchParams: Promise<{ m?: string; aba?: string }>
}) {
  const { user, place } = await pageContext(params, 'operation.update')
  const { m, aba } = await searchParams
  const owner = can(place.role, 'settings.update')
  const tabs = owner ? (Object.keys(TABS) as Tab[]) : SHARED
  const tab = tabs.find((t) => t === aba) ?? tabs[0]
  // Fiscal, Pix e imagens são do dono; as abas do gerente não usam.
  const data = owner ? await profile(user.id, place.id) : null
  const base = `/e/${place.id}/configuracoes`
  const hidden = <><input type="hidden" name="establishmentId" value={place.id} /><input type="hidden" name="section" value={tab} /></>
  const wrong = { identidade: 'Confira o nome.', endereco: 'Confira o CPF ou CNPJ, o WhatsApp e o CEP.', operacao: 'Confira os prazos, a taxa e os horários.', delivery: 'Confira a taxa e a distância.', pagamentos: 'Confira a chave Pix.' }

  return (
    <PanelPage title="Configurações" subtitle={owner ? 'Perfil do estabelecimento' : 'Operação e delivery'} narrow>
      <SubNav label="Partes do perfil" items={tabs.map((key) => ({ href: `${base}?aba=${key}`, label: TABS[key], current: key === tab }))} />
      <Notice message={m === 'bad' ? wrong[tab] : m ? MESSAGES[m] : undefined} good={m === 'ok' || m === 'mp_ok'} />

      {tab === 'identidade' && data && (
        <>
          <section aria-label="Imagens" className="card space-y-6">
            <ImageField establishmentId={place.id} kind="logo" label="Logo" hint="De preferência quadrada. Salva assim que você escolhe." id={data.logo} />
            <ImageField establishmentId={place.id} kind="banner" label="Capa" hint="Faixa larga no topo da tela do cliente. As bordas podem ser cortadas." id={data.banner} />
          </section>
          <DirtyForm action={saveProfile} className="card space-y-4">
            {hidden}
            <Field label="Nome do estabelecimento" name="name" maxLength={80} defaultValue={place.name} required />
            <TextArea label="Descrição" name="description" maxLength={500} placeholder="Peixe na brasa e cerveja gelada, pé na areia." defaultValue={data.description} />
            <Button>Salvar</Button>
          </DirtyForm>
        </>
      )}

      {tab === 'endereco' && data && (
        <DirtyForm action={saveProfile} className="card space-y-4">
          {hidden}
          <Field label="Razão social" name="legalName" maxLength={120} defaultValue={data.legal_name} />
          <Masked kind="document" label="CNPJ ou CPF" name="document" autoCapitalize="characters" value={data.document} />
          <p className="text-base text-muted">Razão social, CNPJ ou CPF e CEP só você vê. O cliente vê o WhatsApp, o endereço e a referência.</p>
          <Masked kind="whatsapp" label="WhatsApp do estabelecimento" name="whatsapp" type="tel" inputMode="tel" value={data.whatsapp} />
          <Masked kind="zip" label="CEP" name="zip" inputMode="numeric" value={data.zip} />
          <Field label="Endereço" name="address" maxLength={200} autoComplete="street-address" defaultValue={data.address} />
          <Field label="Ponto de referência" name="landmark" maxLength={200} placeholder="Em frente ao posto 5" defaultValue={data.landmark} />
          <Button>Salvar</Button>
        </DirtyForm>
      )}

      {tab === 'operacao' && (
        <DirtyForm action={saveOperation} className="card space-y-4">
          {hidden}
          <AcceptingOrders on={place.accepting_orders} />
          <Hours enabled={place.hours_enabled} saved={await openingHours(user.id, place.id)} />
          <AutoApprove enabled={place.auto_approve_enabled} minutes={place.auto_approve_minutes} />
          <CallsToWaiter on={place.calls_to_waiter} />
          <PrepTime minutes={place.prep_minutes} />
          <ServiceFee percent={place.service_percent} />
          <Button>Salvar</Button>
        </DirtyForm>
      )}

      {tab === 'delivery' && (
        <>
          <DirtyForm action={saveDelivery} className="card space-y-4">
            {hidden}
            <DeliveryOptions
              enabled={place.delivery_enabled} feeCents={place.delivery_fee_cents} radius={place.delivery_radius_m}
              point={place.lat !== null && place.lng !== null ? { lat: place.lat, lng: place.lng } : null}
            />
            <Button>Salvar</Button>
          </DirtyForm>
          {place.delivery_enabled && (
            <>
              <MenuLink code={place.queue_code} delivery />
              <p className="card">Para o entregador ver as entregas no celular dele, crie um login em <Link className="font-bold text-brand underline" href={`/e/${place.id}/usuarios`}>Usuários</Link> com a função Entregador.</p>
            </>
          )}
        </>
      )}

      {tab === 'pagamentos' && data && (
        <>
          <DirtyForm action={saveProfile} className="card space-y-4">
            {hidden}
            <Field label="Chave Pix" name="pixKey" maxLength={120} autoComplete="off" autoCapitalize="none" defaultValue={data.pix_key} />
            <p className="text-base text-muted">Aparece em Comandas para a equipe mostrar ao cliente. Este Pix não é conferido sozinho: veja se caiu antes de registrar.</p>
            <Button>Salvar</Button>
          </DirtyForm>
          {onlineEnabled() && (
            <section aria-labelledby="pix" className="card space-y-4">
              <h2 id="pix" className="text-2xl font-bold">Pagamento pelo celular</h2>
              {await hasAccount(user.id, place.id) ? (
                <>
                  <p>Mercado Pago conectado. O dinheiro cai direto na sua conta, e a comanda fecha sozinha quando estiver paga.</p>
                  <form action={disconnect}>
                    {hidden}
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
        </>
      )}
    </PanelPage>
  )
}
