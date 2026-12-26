import Link from 'next/link'
import { can, sees } from '@/auth/permissions'
import { PanelPage } from '@/components/panel'
import { Empty } from '@/components/ui'
import { floorMap, floorWaiters, waitlist } from '@/features/floor/floor'
import { people } from '@/features/floor/types'
import { pageContext } from '../page-context'
import { FloorMap } from './floor-map'
import { FloorNav } from './floor-nav'

export default async function Floor({ params }: { params: Promise<{ establishmentId: string }> }) {
  const { user, place } = await pageContext(params, 'floor.work')
  const [sectors, entries, waiters] = await Promise.all([floorMap(user.id, place.id), waitlist(user.id, place.id), floorWaiters(user.id, place.id)])
  const waiting = entries.filter((e) => e.status === 'waiting')
  const next = waiting[0]
  return (
    <PanelPage title="Mesas">
      <FloorNav place={place} current="map" waiting={waiting.length} />
      {next && (
        <Link href={`/e/${place.id}/mesas/espera`} className="card card-link flex items-center justify-between gap-3 p-4! text-base">
          <span><strong>{waiting.length} {waiting.length === 1 ? 'grupo esperando' : 'grupos esperando'}.</strong> Próximo: {next.name}, {people(next.party)}, há {next.minutes} min.</span>
          <span className="shrink-0 font-bold text-brand underline">Ver a fila</span>
        </Link>
      )}
      {sectors.some((s) => s.spots.length > 0)
        ? <FloorMap establishmentId={place.id} sectors={sectors} waiting={waiting} waiters={waiters} me={place.role === 'waiter' ? user.id : null} bills={sees(place, 'tabs.handle')} />
        : (
          <Empty title="Nenhuma mesa ainda">
            {can(place.role, 'spots.manage')
              ? <p>Crie os setores e as mesas em <Link className="font-bold text-brand underline" href={`/e/${place.id}/mesas/qr`}>Setores e QR</Link>.</p>
              : <p>O dono ou o gerente cria as mesas.</p>}
          </Empty>
        )}
    </PanelPage>
  )
}
