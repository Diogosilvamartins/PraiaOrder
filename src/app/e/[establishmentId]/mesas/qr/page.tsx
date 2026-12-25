import { PanelPage } from '@/components/panel'
import { Sheet } from '@/components/sheet'
import { Badge, Button, Empty, Field, Notice } from '@/components/ui'
import { env } from '@/env'
import { MESSAGES } from '@/features/messages'
import { qrImage } from '@/features/qr-image'
import { sectors, spotName } from '@/features/spots/manage'
import { pageContext } from '../../page-context'
import { StaffForm } from '../../staff-form'
import { change } from '../actions'
import { QueueQr } from '../queue-qr'
import { FloorNav } from '../floor-nav'

const SEATS = { type: 'number', inputMode: 'numeric', min: 1, max: 50, required: true } as const

export default async function Spots({ params, searchParams }: {
  params: Promise<{ establishmentId: string }>; searchParams: Promise<{ m?: string }>
}) {
  const { user, place } = await pageContext(params, 'spots.manage')
  const list = await sectors(user.id, place.id)
  const { m } = await searchParams
  const form = { action: change, establishmentId: place.id }
  // O SVG vai como data: URL, permitido pela CSP, sem injetar HTML.
  const qr = async (token: string) => {
    const url = new URL(`/q/${token}`, env().APP_URL).href
    return { url, image: await qrImage(url) }
  }
  const withQr = await Promise.all(list.map(async (sector) => ({
    ...sector, spots: await Promise.all(sector.spots.map(async (spot) => ({ ...spot, qr: await qr(spot.qr_token) }))),
  })))

  return (
    <PanelPage
      title="Mesas" subtitle="Cada mesa tem um QR. Para imprimir, use o imprimir do navegador."
      actions={
        <Sheet trigger="Novo setor" title="Novo setor" variant="primary">
          <StaffForm {...form} intent="add-sector" className="card space-y-3">
            <Field label="Nome do setor" name="name" maxLength={60} placeholder="Areia" required />
            <Button>Criar setor</Button>
          </StaffForm>
        </Sheet>
      }
    >
      <FloorNav place={place} current="qr" />
      <Notice message={m ? MESSAGES[m] : undefined} good={m === 'ok'} />
      {withQr.length === 0 && <Empty title="Nenhum setor ainda"><p>Crie um setor, como “Areia” ou “Deck”, e depois as mesas dele.</p></Empty>}

      {withQr.map((sector) => (
        <section key={sector.id} data-testid={`sector-${sector.name}`} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
            <h2 className="text-2xl font-bold">{sector.name}</h2>
            <div className="flex flex-wrap gap-3">
              <StaffForm {...form} intent="add-next">
                <input type="hidden" name="sectorId" value={sector.id} />
                <Button variant="secondary" aria-label={`Mais uma mesa em ${sector.name}`}>+ Mesa</Button>
              </StaffForm>
              <Sheet trigger="Outro número" title={`Nova mesa em ${sector.name}`}>
                <StaffForm {...form} intent="add-spot" className="card space-y-3">
                  <input type="hidden" name="sectorId" value={sector.id} />
                  <Field label="Número" name="label" maxLength={20} required />
                  <Field label="Lugares" name="seats" {...SEATS} defaultValue={4} />
                  <Button>Criar mesa</Button>
                </StaffForm>
              </Sheet>
              <StaffForm {...form} intent="delete-sector" id={sector.id} confirm={`Apagar ${sector.name} e as mesas dele?`}>
                <Button variant="danger">Apagar setor</Button>
              </StaffForm>
            </div>
          </div>
          <ul className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
            {sector.spots.map((spot) => (
              <li key={spot.id} data-testid={`spot-${spot.label}`} className="card break-inside-avoid space-y-3 text-center">
                <p className="font-display text-2xl font-bold">{spotName(spot)}</p>
                <p className="text-muted">{place.name}, {sector.name}</p>
                <p className="text-muted print:hidden">{spot.seats} {spot.seats === 1 ? 'lugar' : 'lugares'}</p>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img className="mx-auto w-52 rounded-control border border-line bg-white p-1" src={spot.qr.image} alt={`QR de ${spotName(spot)}`} />
                <p className="font-semibold">Aponte a câmera para pedir</p>
                <a className="block text-sm break-all text-brand underline print:hidden" href={spot.qr.url}>{spot.qr.url}</a>
                <p className="print:hidden">{spot.active ? <Badge tone="good">Ativo</Badge> : <Badge tone="warn">Desativado</Badge>}</p>
                <div className="print:hidden">
                  <Sheet trigger="Opções" title={spotName(spot)} full>
                    <StaffForm {...form} intent="seats" id={spot.id} className="card space-y-3">
                      <Field label="Lugares" name="seats" {...SEATS} defaultValue={spot.seats} />
                      <Button variant="secondary">Salvar lugares</Button>
                    </StaffForm>
                    <StaffForm {...form} intent="toggle-spot" id={spot.id}><Button variant="secondary">{spot.active ? 'Desativar' : 'Reativar'}</Button></StaffForm>
                    <StaffForm {...form} intent="rotate-qr" id={spot.id} confirm="O QR impresso deixa de valer. Gerar outro?"><Button variant="secondary">Gerar QR novo</Button></StaffForm>
                    <StaffForm {...form} intent="delete-spot" id={spot.id} confirm={`Apagar ${spotName(spot)}?`}><Button variant="danger">Apagar</Button></StaffForm>
                  </Sheet>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {withQr.length > 0 && (
        <section className="space-y-4">
          <h2 className="text-2xl font-bold print:hidden">Lista de espera</h2>
          <div className="card mx-auto max-w-sm break-inside-avoid space-y-3 text-center">
            <p className="font-display text-2xl font-bold">Lista de espera</p>
            <p className="text-muted">{place.name}</p>
            <QueueQr code={place.queue_code} />
            <p className="font-semibold">Aponte a câmera para entrar na fila</p>
          </div>
        </section>
      )}
    </PanelPage>
  )
}
