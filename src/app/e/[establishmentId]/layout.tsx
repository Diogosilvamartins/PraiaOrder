import type { Viewport } from 'next'
import type { ReactNode } from 'react'
import { requireUser } from '@/auth/session'
import { Live } from '@/components/live'
import { Panel } from '@/components/panel'
import { accountNav, placeNav } from '@/features/panel/nav'
import { PALETTES } from '@/features/palette'
import { memberContext } from '@/features/team/queries'

/** A barra do navegador do celular acompanha a cor da equipe. */
export async function generateViewport({ params }: { params: Promise<{ establishmentId: string }> }): Promise<Viewport> {
  const user = await requireUser()
  const place = await memberContext(user.id, (await params).establishmentId)
  return { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: PALETTES[place.palette].swatch }
}

export default async function PlaceLayout({ params, children }: { params: Promise<{ establishmentId: string }>; children: ReactNode }) {
  const user = await requireUser()
  const place = await memberContext(user.id, (await params).establishmentId)
  // O "Meu estabelecimento" sai daqui: dentro de um, o "Início" já é ele. Com vários, fica a troca.
  const account = (await accountNav(user.id)).filter((i) => i.label !== 'Meu estabelecimento')
  return (
    <Panel subtitle={place.name} items={[...placeNav(place, place.status === 'active'), ...account]}>
      {place.status === 'active' && <Live establishmentId={place.id} />}
      {/* A cor da equipe vale para a tela toda: o CSS procura por este atributo. */}
      <div data-paleta={place.palette} className="contents">{children}</div>
    </Panel>
  )
}
