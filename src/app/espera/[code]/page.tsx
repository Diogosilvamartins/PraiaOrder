import type { Metadata } from 'next'
import { Contact } from '@/components/contact'
import { EstablishmentHeader } from '@/components/establishment-header'
import { Page } from '@/components/ui'
import { queueView } from '@/features/queue/queue'
import { Join } from './join'
import { Waiting } from './waiting'

export const metadata: Metadata = { title: 'Lista de espera', robots: { index: false } }

export default async function Queue({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  const view = await queueView(code)
  if (!view) return <Page title="Este código não vale mais"><p>Fale com alguém da equipe para entrar na fila.</p></Page>
  const open = view.entry && (view.entry.status === 'waiting' || view.entry.status === 'called')
  return (
    <main className="mx-auto max-w-xl space-y-6 p-4 md:p-6">
      <EstablishmentHeader about={view.about}><p className="mt-1 text-xl font-semibold text-brand-soft">Lista de espera</p></EstablishmentHeader>
      {view.entry && <Waiting key={view.entry.id} code={code} entry={view.entry} />}
      {!open && <Join code={code} />}
      <Contact about={view.about} />
    </main>
  )
}
