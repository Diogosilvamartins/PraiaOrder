import { ActionButton } from '@/components/action-button'
import { PanelPage } from '@/components/panel'
import { Party } from '@/components/party'
import { Sheet } from '@/components/sheet'
import { Badge, Button, Empty, Field, LinkButton, Notice } from '@/components/ui'
import { formatWhatsapp } from '@/features/customer/identity'
import { waitlist } from '@/features/floor/floor'
import { people, type Entry } from '@/features/floor/types'
import { MESSAGES } from '@/features/messages'
import { pageContext } from '../../page-context'
import { StaffForm } from '../../staff-form'
import { FloorNav } from '../floor-nav'
import { QueueQr } from '../queue-qr'
import { add } from './actions'

const notice = (e: Entry, place: string) => encodeURIComponent(
  `Oi, ${e.name}! ${e.spot ? `Sua mesa no ${place} está pronta: ${e.spot}.` : `Chegou a sua vez no ${place}.`} Pode vir.`)

export default async function Waitlist({ params, searchParams }: {
  params: Promise<{ establishmentId: string }>; searchParams: Promise<{ m?: string }>
}) {
  const { user, place } = await pageContext(params, 'floor.work')
  const entries = await waitlist(user.id, place.id)
  const { m } = await searchParams
  const called = entries.filter((e) => e.status === 'called'), waiting = entries.filter((e) => e.status === 'waiting')
  const past = entries.filter((e) => e.status === 'seated' || e.status === 'cancelled').slice(0, 20)
  const step = (e: Entry, name: 'call' | 'seat' | 'cancel') => ({ establishmentId: place.id, body: { kind: 'queue', id: e.id, step: name } })

  return (
    <PanelPage
      title="Mesas" subtitle="Quando uma mesa é liberada, o primeiro grupo que cabe nela é chamado sozinho"
      actions={
        <>
          <Sheet trigger="Adicionar cliente" title="Adicionar à lista de espera" variant="primary">
            <StaffForm action={add} establishmentId={place.id} intent="add" className="card space-y-5">
              <Field label="Nome" name="name" autoCapitalize="words" autoComplete="off" minLength={2} maxLength={60} required />
              <Party />
              <Field label="WhatsApp (opcional)" name="whatsapp" type="tel" inputMode="tel" autoComplete="off" placeholder="(73) 99999-0000" maxLength={30} />
              <Button>Colocar na fila</Button>
            </StaffForm>
          </Sheet>
          <Sheet trigger="QR da espera" title="QR da lista de espera" icon="qr">
            <p>O cliente aponta a câmera, diz nome, WhatsApp e quantas pessoas, e acompanha a fila pelo celular.</p>
            <QueueQr code={place.queue_code} />
          </Sheet>
        </>
      }
    >
      <FloorNav place={place} current="queue" waiting={waiting.length} />
      <Notice message={m === 'bad' ? 'Confira o nome e o WhatsApp com DDD, como (73) 99999-0000.' : m ? MESSAGES[m] : undefined} good={m === 'ok'} />

      {called.length === 0 && waiting.length === 0 && (
        <Empty title="Ninguém esperando"><p>Toque em Adicionar cliente, ou deixe o QR da espera na entrada.</p></Empty>
      )}
      {called.length > 0 && (
        <section aria-labelledby="called" className="space-y-3">
          <h2 id="called" className="text-2xl font-bold">Chamados</h2>
          <ul className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
            {called.map((e) => (
              <li key={e.id} data-testid={`wait-${e.name}`} className="card space-y-3 border-2 border-good!">
                <Who entry={e}><Badge tone="good">{e.spot ?? 'Chamado'}</Badge></Who>
                <ActionButton {...step(e, 'seat')} label={`${e.name} chegou`}>Chegou</ActionButton>
                {e.whatsapp && <LinkButton variant="secondary" href={`https://wa.me/${e.whatsapp}?text=${notice(e, place.name)}`} target="_blank" rel="noopener noreferrer">Avisar no WhatsApp</LinkButton>}
                <ActionButton {...step(e, 'cancel')} label={`${e.name} não veio`} variant="danger" confirm={`Tirar ${e.name} da fila?`}>Não veio</ActionButton>
              </li>
            ))}
          </ul>
        </section>
      )}
      {waiting.length > 0 && (
        <section aria-labelledby="waiting" className="space-y-3">
          <h2 id="waiting" className="text-2xl font-bold">Em espera</h2>
          <ol className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
            {waiting.map((e, i) => (
              <li key={e.id} data-testid={`wait-${e.name}`} className="card space-y-3">
                <Who entry={e}><Badge>{i + 1}º da fila</Badge></Who>
                <ActionButton {...step(e, 'call')} label={`Chamar ${e.name}`}>Chamar</ActionButton>
                <div className="grid grid-cols-2 gap-2">
                  <ActionButton {...step(e, 'seat')} variant="secondary" label={`${e.name} já sentou`}>Já sentou</ActionButton>
                  <ActionButton {...step(e, 'cancel')} variant="danger" label={`Tirar ${e.name} da fila`} confirm={`Tirar ${e.name} da fila?`}>Tirar</ActionButton>
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}
      {past.length > 0 && (
        <details className="card">
          <summary className="flex min-h-12 cursor-pointer items-center font-bold text-brand">Histórico de hoje ({past.length})</summary>
          <ul className="divide-y divide-line">
            {past.map((e) => (
              <li key={e.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span>{e.time}, {e.name}, {people(e.party)}</span><span>{e.status === 'seated' ? e.spot ?? 'Sentou' : 'Saiu da fila'}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className="text-base text-muted">Nome e WhatsApp são apagados um dia depois.</p>
    </PanelPage>
  )
}

function Who({ entry, children }: { entry: Entry; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="flex flex-wrap items-center justify-between gap-2"><span className="font-display text-xl font-bold break-words">{entry.name}</span>{children}</p>
      <p>{people(entry.party)}, desde {entry.time}, há {entry.minutes} min</p>
      {entry.whatsapp && <p className="text-muted">{formatWhatsapp(entry.whatsapp)}</p>}
    </div>
  )
}
