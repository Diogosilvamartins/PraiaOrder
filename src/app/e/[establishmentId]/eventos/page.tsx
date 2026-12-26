import { Icon } from '@/components/icons'
import { PanelPage } from '@/components/panel'
import { Sheet } from '@/components/sheet'
import { Badge, Empty, Notice } from '@/components/ui'
import { events } from '@/features/events/manage'
import { eventDate } from '@/features/events/types'
import { MESSAGES } from '@/features/messages'
import { Switch } from '../cardapio/switch'
import { pageContext } from '../page-context'
import { StaffForm } from '../staff-form'
import { change } from './actions'
import { EventForm } from './event-form'

const ICON = 'flex size-12 items-center justify-center rounded-control hover:bg-brand-soft active:scale-95'

export default async function Events({ params, searchParams }: { params: Promise<{ establishmentId: string }>; searchParams: Promise<{ m?: string }> }) {
  const { user, place } = await pageContext(params, 'menu.manage')
  const [list, { m }] = await Promise.all([events(user.id, place.id), searchParams])
  const form = { action: change, establishmentId: place.id }
  return (
    <PanelPage
      title="Eventos" subtitle="Aparecem para o cliente no cardápio e na página do estabelecimento"
      actions={<Sheet trigger="Novo evento" title="Novo evento" variant="primary"><EventForm establishmentId={place.id} /></Sheet>}
    >
      <Notice message={m ? MESSAGES[m] : undefined} good={m === 'ok'} />
      {list.length === 0 && <Empty title="Nenhum evento ainda"><p>Música ao vivo, feijoada de sábado ou uma promoção: crie e o cliente vê na hora.</p></Empty>}
      <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {list.map((event) => (
          <li key={event.id} data-testid={`event-${event.title}`} className="card flex flex-col gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {event.image && <img src={`/imagem/${event.image}`} alt={`Foto de ${event.title}`} loading="lazy" className="h-40 w-full rounded-control object-cover" />}
            <p className="font-display text-xl font-bold break-words">{event.title}</p>
            <p className="flex flex-wrap items-center gap-2 font-semibold"><Icon name="clock" className="size-5" />{event.startsAt ? eventDate(event.startsAt) : 'Sem data'}{event.over && <Badge tone="warn">Já passou</Badge>}</p>
            {event.description && <p className="whitespace-pre-line text-muted">{event.description}</p>}
            <div className="mt-auto flex items-center justify-between gap-3 border-t border-line pt-3">
              <StaffForm {...form} intent="toggle" id={event.id}><Switch label={`${event.title} aparecendo`} on={event.active} words={['Aparecendo', 'Escondido']} /></StaffForm>
              <div className="-mr-2 flex shrink-0 items-center">
                <Sheet trigger={<Icon name="pencil" />} look={ICON} label={`Editar ${event.title}`} title={event.title}><EventForm establishmentId={place.id} event={event} /></Sheet>
                <StaffForm {...form} intent="delete" id={event.id} className="" confirm={`Excluir ${event.title}? Isso não pode ser desfeito.`}>
                  <button aria-label={`Excluir ${event.title}`} title={`Excluir ${event.title}`} className={`${ICON} text-price`}><Icon name="trash" /></button>
                </StaffForm>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </PanelPage>
  )
}
