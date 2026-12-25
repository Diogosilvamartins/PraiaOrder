import { sql } from 'drizzle-orm'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireUser } from '@/auth/session'
import { Button, Field, Notice, Page } from '@/components/ui'
import { withUser } from '@/db/with-user'
import { MESSAGES } from '@/features/messages'
import { isPlatformAdmin } from '@/features/team/queries'
import { logout } from '../entrar/actions'
import { createPlace, setStatus } from './actions'

export default async function Platform({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const user = await requireUser()
  if (!(await isPlatformAdmin(user.id))) notFound()
  const places = await withUser(user.id, async (tx) => Array.from(await tx.execute(
    sql`select id, name, status from public.establishments order by name limit 200`)) as
    { id: string; name: string; status: 'active' | 'suspended' }[])
  const { m } = await searchParams
  return (
    <Page title="Plataforma">
      <Notice message={m ? MESSAGES[m] : undefined} />
      <form action={createPlace} className="space-y-4">
        <Field label="Nome do estabelecimento" name="name" maxLength={80} required />
        <Field label="Usuário do dono" name="username" autoCapitalize="none" autoComplete="off" required />
        <Field label="Senha do dono" name="password" type="password" autoComplete="new-password" minLength={10} required />
        <Button>Criar estabelecimento</Button>
      </form>
      <ul className="space-y-3">
        {places.map((p) => (
          <li key={p.id} data-testid={`place-${p.name}`} className="space-y-2 rounded-lg border-2 border-black p-3">
            <p><strong>{p.name}</strong> · {p.status === 'active' ? 'Ativo' : 'Suspenso'}</p>
            <form action={setStatus}>
              <input type="hidden" name="id" value={p.id} />
              <input type="hidden" name="status" value={p.status === 'active' ? 'suspended' : 'active'} />
              <Button variant="secondary">{p.status === 'active' ? 'Suspender' : 'Reativar'}</Button>
            </form>
          </li>
        ))}
      </ul>
      <Link className="block underline" href="/senha">Trocar minha senha</Link>
      <form action={logout}><Button variant="secondary">Sair</Button></form>
    </Page>
  )
}
