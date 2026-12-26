'use client'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { ActionButton } from '@/components/action-button'
import { Icon } from '@/components/icons'
import { useRemembered } from '@/components/remembered'
import { Sheet } from '@/components/sheet'
import { Button, buttonClass } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { people, SPOT_STATUS, type Entry, type FloorSector, type FloorSpot, type SpotStatus } from '@/features/floor/types'
import { formatPrice } from '@/features/money'

type Filter = SpotStatus | 'all'
const HOLD = { occupied: { label: 'Ocupar', look: 'primary' }, reserved: { label: 'Reservar', look: 'warn' }, free: { label: 'Liberar', look: 'good' } } as const
type Next = keyof typeof HOLD

/** Cada mesa mostra a situação e o botão do próximo passo mais provável. O resto fica a um toque, na gaveta da mesa. */
export function FloorMap({ establishmentId, sectors, waiting, waiters, me, bills }: {
  /** Se a pessoa vê a tela Comandas. */ bills: boolean
  establishmentId: string; sectors: FloorSector[]; waiting: Entry[]; waiters: { id: string; name: string }[]; /** Só para o garçom. */ me: string | null
}) {
  const [filter, setFilter] = useRemembered<Filter>(`mesas:${establishmentId}`, 'all')
  const spots = sectors.flatMap((s) => s.spots)
  const count = (status: SpotStatus) => spots.filter((s) => s.status === status).length
  const chip = (value: Filter, label: string, n: number) => (
    <button
      key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}
      className={`inline-flex min-h-12 shrink-0 items-center gap-2 rounded-full border-2 px-4 font-bold ${value === 'all' ? (filter === 'all' ? 'border-ink bg-ink text-white' : 'border-ink bg-white') : SPOT_STATUS[value][filter === value ? 'solid' : 'soft']}`}
    >
      {value !== 'all' && <Icon name={SPOT_STATUS[value].icon} className="size-5" />}{label} <span className="font-normal">{n}</span>
    </button>
  )

  return (
    <>
      <div role="group" aria-label="Filtrar mesas" className="-mx-4 flex gap-2 overflow-x-auto px-4 py-1 sm:mx-0 sm:flex-wrap sm:px-0">
        {chip('all', 'Todas', spots.length)}
        {(Object.keys(SPOT_STATUS) as SpotStatus[]).map((status) => chip(status, SPOT_STATUS[status].plural, count(status)))}
      </div>
      {filter !== 'all' && count(filter) === 0 && <p className="text-muted">Nenhuma mesa nesta situação agora.</p>}
      {sectors.map((sector) => {
        const shown = sector.spots.filter((s) => filter === 'all' || s.status === filter)
        return shown.length > 0 && (
          <section key={sector.id} aria-label={sector.name} className="space-y-3">
            <h2 className="text-2xl font-bold">{sector.name}</h2>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
              {shown.map((spot) => (
                <Spot key={spot.id} bills={bills} establishmentId={establishmentId} spot={spot} waiting={waiting} waiter={<SpotWaiter establishmentId={establishmentId} spot={spot} waiters={waiters} me={me} />} />
              ))}
            </ul>
          </section>
        )
      })}
    </>
  )
}

function Spot({ establishmentId, spot, waiting, waiter, bills }: { bills: boolean; establishmentId: string; spot: FloorSpot; waiting: Entry[]; waiter: ReactNode }) {
  const { label, icon, look } = SPOT_STATUS[spot.status]
  const name = `Mesa ${spot.label}`
  const hold = (next: Next) => (
    <ActionButton key={next} establishmentId={establishmentId} variant={HOLD[next].look} label={`${HOLD[next].label} ${name}`} body={{ kind: 'hold', id: spot.id, seen: spot.hold, next }}>{HOLD[next].label}</ActionButton>
  )
  const attend = spot.call && <ActionButton establishmentId={establishmentId} label={`Atender ${name}`} variant="bill" body={{ kind: 'resolve', id: spot.call }}>Atender</ActionButton>
  const seat = spot.group && <ActionButton establishmentId={establishmentId} label={`${spot.group.name} chegou`} body={{ kind: 'queue', id: spot.group.id, step: 'seat' }}>Chegou</ActionButton>
  const bill = <Link href={`/e/${establishmentId}/comandas`} className={buttonClass(spot.status === 'bill' ? 'bill' : 'primary')}>Ver comanda</Link>
  const order = <Link href={`/e/${establishmentId}/mesas/${spot.id}`} className={buttonClass()}><Icon name="pencil" className="size-5" />Lançar pedido</Link>
  const quick = attend || (spot.tab && bills ? bill : seat || hold(spot.status === 'free' || spot.status === 'reserved' ? 'occupied' : 'free'))
  const fits = spot.status === 'free' ? waiting.filter((e) => e.party <= spot.seats).slice(0, 3) : []

  return (
    <li data-testid={`floor-${spot.label}`} className="flex flex-col gap-2">
      <Sheet
        title={name}
        look={`relative flex min-h-36 w-full grow flex-col items-center justify-center gap-1 rounded-card border-2 p-3 text-center shadow-card transition active:scale-[0.98] ${look} ${spot.call ? 'ring-4 ring-price ring-offset-2' : ''}`}
        trigger={(
          <>
            {spot.call && <span className="absolute -top-3 inline-flex items-center gap-1 rounded-full bg-price px-3 py-1 text-base font-bold text-white motion-safe:animate-bounce"><Icon name="bell" className="size-4" />Chamando</span>}
            <span className="font-display text-3xl font-bold break-all"><span className="sr-only">Mesa </span>{spot.label}</span>
            <span className="inline-flex items-center gap-1.5 font-bold"><Icon name={icon} className="size-5" />{label}</span>
            <span className="text-base">{spot.since ? `Desde ${spot.since}` : `${spot.seats} ${spot.seats === 1 ? 'lugar' : 'lugares'}`}</span>
            {spot.tab && <span className="text-base font-bold">{formatPrice(spot.tab.due)}</span>}
            {spot.group && <span className="max-w-full truncate text-base font-bold">{spot.group.name}</span>}
            {spot.waiter && <span className="max-w-full truncate text-base"><span className="sr-only">Garçom </span>{spot.waiter.name}</span>}
          </>
        )}
      >
        <p className="text-xl font-bold">{label}{spot.since && `, desde ${spot.since}`}. {spot.seats} {spot.seats === 1 ? 'lugar' : 'lugares'}.</p>
        {attend}
        {order}
        {spot.tab && (
          <div className="card space-y-3">
            <p className="font-bold">Falta receber {formatPrice(spot.tab.due)}</p>
            <ul className="divide-y divide-line">
              {spot.tab.items.map((item, i) => (
                <li key={i} className="flex justify-between gap-3 py-2">
                  <span>{item.quantity}x {item.name}</span>
                  <span className={item.progress === 'ready' ? 'font-bold text-good' : 'text-muted'}>{PROGRESS[item.progress]}</span>
                </li>
              ))}
            </ul>
            {bills && bill}
          </div>
        )}
        {spot.group && (
          <div className="card space-y-3">
            <p>Guardada para <strong>{spot.group.name}</strong>, {people(spot.group.party)}, da lista de espera.</p>
            {seat}
            <ActionButton establishmentId={establishmentId} variant="danger" body={{ kind: 'queue', id: spot.group.id, step: 'cancel' }} confirm={`Tirar ${spot.group.name} da fila? A mesa vai para o próximo.`}>Não veio</ActionButton>
          </div>
        )}
        {waiter}
        {fits.map((e) => (
          <ActionButton key={e.id} establishmentId={establishmentId} body={{ kind: 'queue', id: e.id, step: 'call', spotId: spot.id }}>{`Chamar ${e.name}, ${people(e.party)}`}</ActionButton>
        ))}
        {!spot.tab && !spot.group && (Object.keys(HOLD) as Next[]).filter((next) => next !== spot.hold).map(hold)}
      </Sheet>
      {quick}
    </li>
  )
}

/** O dono e o gerente tocam no nome; o garçom só assume ou larga. */
function SpotWaiter({ establishmentId, spot, waiters, me }: { establishmentId: string; spot: FloorSpot; waiters: { id: string; name: string }[]; me: string | null }) {
  const { send, busy, error } = useAct(establishmentId)
  const set = (waiter: string | null) => void send({ kind: 'table-waiter', id: spot.id, waiter })
  const mine = me !== null && spot.waiter?.id === me
  if (!waiters.length && !me && !spot.waiter) return null
  return (
    <div className="card space-y-3">
      <p>{mine ? <strong>Você cuida desta mesa</strong> : <>Garçom da mesa: <strong>{spot.waiter?.name ?? 'o primeiro que atender'}</strong></>}</p>
      {waiters.length > 0 && (
        <div role="group" aria-label="Garçom da mesa" className="flex flex-wrap gap-2">
          {waiters.map((w) => {
            const on = spot.waiter?.id === w.id
            return (
              <button key={w.id} type="button" aria-pressed={on} disabled={busy} onClick={() => set(on ? null : w.id)} className={`min-h-12 rounded-full border-2 px-4 font-bold active:scale-[0.98] disabled:opacity-60 ${on ? 'border-brand bg-brand text-white' : 'border-field bg-white'}`}>{w.name}</button>
            )
          })}
        </div>
      )}
      {me && <Button type="button" variant="secondary" disabled={busy} onClick={() => set(mine ? null : me)}>{mine ? 'Largar esta mesa' : 'Assumir esta mesa'}</Button>}
      {error && <p role="alert" className="text-base font-semibold text-price">{error}</p>}
    </div>
  )
}

const PROGRESS: Record<string, string> = { queued: 'Aguardando', preparing: 'Preparando', ready: 'Pronto', delivered: 'Entregue' }
