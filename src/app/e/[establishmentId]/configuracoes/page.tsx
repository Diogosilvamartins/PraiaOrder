import Link from 'next/link'
import { notFound } from 'next/navigation'
import { can } from '@/auth/permissions'
import { requireUser } from '@/auth/session'
import { Button, Field, Notice, Page } from '@/components/ui'
import { MESSAGES } from '@/features/messages'
import { memberContext } from '@/features/team/queries'
import { save } from './actions'

export default async function Settings({ params, searchParams }: {
  params: Promise<{ establishmentId: string }>; searchParams: Promise<{ m?: string }>
}) {
  const user = await requireUser()
  const place = await memberContext(user.id, (await params).establishmentId)
  if (!can(place.role, 'settings.update')) notFound()
  const { m } = await searchParams
  return (
    <Page title="Configurações">
      <Notice message={m === 'invalid' ? 'O prazo vai de 1 a 60 minutos.' : m ? MESSAGES[m] : undefined} />
      <form action={save} className="space-y-4">
        <input type="hidden" name="establishmentId" value={place.id} />
        <label className="flex min-h-12 items-center gap-3 font-semibold">
          <input className="size-7" type="checkbox" name="enabled" defaultChecked={place.auto_approve_enabled} />
          Aprovar pedidos automaticamente
        </label>
        <Field label="Prazo em minutos" name="minutes" type="number" min={1} max={60} defaultValue={place.auto_approve_minutes} required />
        <Button>Salvar</Button>
      </form>
      <Link className="underline" href={`/e/${place.id}`}>Voltar</Link>
    </Page>
  )
}
