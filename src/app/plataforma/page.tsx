import { sql } from 'drizzle-orm'
import { notFound } from 'next/navigation'
import { requireUser } from '@/auth/session'
import { PanelPage } from '@/components/panel'
import { Badge, Button, Field, Notice } from '@/components/ui'
import { withUser } from '@/db/with-user'
import { MESSAGES } from '@/features/messages'
import { isPlatformAdmin } from '@/features/team/queries'
import { createPlace, setStatus } from './actions'

export default async function Platform({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const user = await requireUser()
  if (!(await isPlatformAdmin(user.id))) notFound()
  const places = await withUser(user.id, async (tx) => Array.from(await tx.execute(
    sql`select id, name, status from public.establishments order by name limit 200`)) as
    { id: string; name: string; status: 'active' | 'suspended' }[])
  const { m } = await searchParams
  return (
    <PanelPage title="Plataforma" subtitle="Estabelecimentos" narrow>
      <Notice message={m ? MESSAGES[m] : undefined} good={m === 'ok'} />
      <form action={createPlace} className="card space-y-4">
        <Field label="Nome do estabelecimento" name="name" maxLength={80} required />
        <Field label="Usuário do dono" name="username" autoCapitalize="none" autoComplete="off" required />
        <Field label="Senha do dono" name="password" type="password" autoComplete="new-password" minLength={10} required />
        <Button>Criar estabelecimento</Button>
      </form>
      <ul className="grid gap-4 sm:grid-cols-2">
        {places.map((p) => (
          <li key={p.id} data-testid={`place-${p.name}`} className="card space-y-2">
            <p className="flex items-center justify-between gap-3"><strong className="min-w-0 truncate">{p.name}</strong><Badge tone={p.status === 'active' ? 'good' : 'warn'}>{p.status === 'active' ? 'Ativo' : 'Suspenso'}</Badge></p>
            <form action={setStatus}>
              <input type="hidden" name="id" value={p.id} />
              <input type="hidden" name="status" value={p.status === 'active' ? 'suspended' : 'active'} />
              <Button variant="secondary">{p.status === 'active' ? 'Suspender' : 'Reativar'}</Button>
            </form>
          </li>
        ))}
      </ul>
    </PanelPage>
  )
}
