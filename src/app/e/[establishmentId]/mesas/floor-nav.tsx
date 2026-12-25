import { can } from '@/auth/permissions'
import { SubNav } from '@/components/sub-nav'
import type { Establishment } from '@/features/team/queries'

export function FloorNav({ place, current, waiting }: { place: Establishment; current: 'map' | 'queue' | 'qr'; waiting?: number }) {
  const base = `/e/${place.id}/mesas`
  return (
    <SubNav
      label="Partes de Mesas"
      items={[
        { href: base, label: 'Mapa', current: current === 'map' },
        { href: `${base}/espera`, label: 'Lista de espera', current: current === 'queue', count: waiting },
        ...(can(place.role, 'spots.manage') ? [{ href: `${base}/qr`, label: 'Setores e QR', current: current === 'qr' }] : []),
      ]}
    />
  )
}
