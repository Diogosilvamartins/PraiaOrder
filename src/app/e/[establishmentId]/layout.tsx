import type { ReactNode } from 'react'
import { requireUser } from '@/auth/session'
import { Live } from '@/components/live'
import { Panel } from '@/components/panel'
import { accountNav, placeNav } from '@/features/panel/nav'
import { memberContext } from '@/features/team/queries'

export default async function PlaceLayout({ params, children }: { params: Promise<{ establishmentId: string }>; children: ReactNode }) {
  const user = await requireUser()
  const place = await memberContext(user.id, (await params).establishmentId)
  // O "Meu estabelecimento" sai daqui: dentro de um, o "Início" já é ele. Com vários, fica a troca.
  const account = (await accountNav(user.id)).filter((i) => i.label !== 'Meu estabelecimento')
  return (
    <Panel subtitle={place.name} items={[...placeNav(place.id, place.role, place.status === 'active'), ...account]}>
      {place.status === 'active' && <Live establishmentId={place.id} />}
      {children}
    </Panel>
  )
}
