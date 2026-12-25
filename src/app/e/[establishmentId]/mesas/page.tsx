import Link from 'next/link'
import QRCode from 'qrcode'
import { Button, Field, Notice, Page, Select } from '@/components/ui'
import { env } from '@/env'
import { MESSAGES } from '@/features/messages'
import { sectors, spotName } from '@/features/spots/manage'
import { pageContext } from '../page-context'
import { StaffForm } from '../staff-form'
import { change } from './actions'

export default async function Spots({ params, searchParams }: {
  params: Promise<{ establishmentId: string }>; searchParams: Promise<{ m?: string }>
}) {
  const { user, place } = await pageContext(params, 'spots.manage')
  const list = await sectors(user.id, place.id)
  const { m } = await searchParams
  const form = { action: change, establishmentId: place.id }
  const summary = 'min-h-12 cursor-pointer py-2 font-semibold underline print:hidden'
  // O SVG vai como data: URL, permitido pela CSP, sem injetar HTML.
  const qr = async (token: string) => {
    const url = new URL(`/q/${token}`, env().APP_URL).href
    const svg = await QRCode.toString(url, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' })
    return { url, image: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` }
  }
  const withQr = await Promise.all(list.map(async (sector) => ({
    ...sector, spots: await Promise.all(sector.spots.map(async (spot) => ({ ...spot, qr: await qr(spot.qr_token) }))),
  })))

  return (
    <Page title="Mesas e guarda-sóis">
      <div className="space-y-4 print:hidden">
        <Notice message={m ? MESSAGES[m] : undefined} />
        <StaffForm {...form} intent="add-sector">
          <Field label="Novo setor" name="name" maxLength={60} placeholder="Areia" required />
          <Button>Criar setor</Button>
        </StaffForm>
        {list.length > 0 && <p>Para imprimir os códigos, use o imprimir do navegador.</p>}
      </div>

      {withQr.map((sector) => (
        <section key={sector.id} data-testid={`sector-${sector.name}`} className="space-y-3 border-t-4 border-black pt-4">
          <h2 className="text-xl font-bold">{sector.name}</h2>
          <ul className="space-y-3">
            {sector.spots.map((spot) => (
              <li key={spot.id} data-testid={`spot-${spot.label}`} className="break-inside-avoid space-y-2 rounded-lg border-2 border-black p-3 text-center">
                <p className="text-2xl font-bold">{spotName(spot)}</p>
                <p>{place.name}, {sector.name}</p>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img className="mx-auto w-56" src={spot.qr.image} alt={`QR de ${spotName(spot)}`} />
                <p className="font-semibold">Aponte a câmera para pedir</p>
                <a className="block break-all text-sm underline print:hidden" href={spot.qr.url}>{spot.qr.url}</a>
                {!spot.active && <p className="font-bold">Desativado</p>}
                <details className="text-left print:hidden">
                  <summary className={summary}>Opções</summary>
                  <div className="space-y-2">
                    <StaffForm {...form} intent="toggle-spot" id={spot.id}><Button variant="secondary">{spot.active ? 'Desativar' : 'Reativar'}</Button></StaffForm>
                    <StaffForm {...form} intent="rotate-qr" id={spot.id}><Button variant="secondary">Gerar QR novo (o impresso deixa de valer)</Button></StaffForm>
                    <StaffForm {...form} intent="delete-spot" id={spot.id}><Button variant="secondary">Apagar</Button></StaffForm>
                  </div>
                </details>
              </li>
            ))}
          </ul>
          <details className="print:hidden">
            <summary className={summary}>Novo local em {sector.name}</summary>
            <StaffForm {...form} intent="add-spot">
              <input type="hidden" name="sectorId" value={sector.id} />
              <Select label="Tipo" name="kind" defaultValue="umbrella">
                <option value="umbrella">Guarda-sol</option>
                <option value="table">Mesa</option>
              </Select>
              <Field label="Número" name="label" maxLength={20} required />
              <Button>Criar local</Button>
            </StaffForm>
          </details>
          <details className="print:hidden">
            <summary className={summary}>Apagar setor</summary>
            <StaffForm {...form} intent="delete-sector" id={sector.id}><Button variant="secondary">Apagar {sector.name} e os locais dele</Button></StaffForm>
          </details>
        </section>
      ))}
      <Link className="underline print:hidden" href={`/e/${place.id}`}>Voltar</Link>
    </Page>
  )
}
