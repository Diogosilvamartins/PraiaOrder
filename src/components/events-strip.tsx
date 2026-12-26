import { Icon } from '@/components/icons'
import { eventDate, type PublicEvent } from '@/features/events/types'

/** Eventos e promoções que o cliente vê. Sem nenhum, não aparece. */
export function EventsStrip({ events }: { events: PublicEvent[] }) {
  if (events.length === 0) return null
  return (
    <section aria-label="Eventos e promoções" className="space-y-3">
      <h2 className="text-2xl font-bold">Eventos e promoções</h2>
      <ul className="-mx-4 flex snap-x scroll-px-4 gap-4 overflow-x-auto px-4 pb-2">
        {events.map((event) => (
          <li key={event.id} className="w-72 shrink-0 snap-start overflow-hidden rounded-card border border-line bg-card shadow-card">
            {/* eslint-disable-next-line @next/next/no-img-element -- já vem no tamanho certo e com cache definitivo */}
            {event.image && <img src={`/imagem/${event.image}`} alt="" loading="lazy" className="h-36 w-full object-cover" />}
            <div className="space-y-1 p-4">
              <h3 className="text-xl font-bold break-words">{event.title}</h3>
              {event.startsAt && <p className="flex items-center gap-2 font-semibold text-brand"><Icon name="clock" className="size-5" />{eventDate(event.startsAt)}</p>}
              {event.description && <p className="text-base whitespace-pre-line text-muted">{event.description}</p>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
