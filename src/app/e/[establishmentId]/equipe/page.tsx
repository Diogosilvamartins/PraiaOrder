import Link from 'next/link'
import { notFound } from 'next/navigation'
import { can, canAssign, ROLE_LABELS, ROLES } from '@/auth/permissions'
import { requireUser } from '@/auth/session'
import { Button, Field, Notice, Page, Select } from '@/components/ui'
import { MESSAGES } from '@/features/messages'
import { memberContext, team } from '@/features/team/queries'
import { create, remove, resetPassword } from './actions'

export default async function Team({ params, searchParams }: {
  params: Promise<{ establishmentId: string }>; searchParams: Promise<{ m?: string }>
}) {
  const user = await requireUser()
  const place = await memberContext(user.id, (await params).establishmentId)
  if (!can(place.role, 'team.manage')) notFound()
  const members = await team(user.id, place.id)
  const { m } = await searchParams
  const hidden = <input type="hidden" name="establishmentId" value={place.id} />

  return (
    <Page title="Equipe">
      <Notice message={m ? MESSAGES[m] : undefined} />
      <form action={create} className="space-y-4">
        {hidden}
        <Field label="Usuário" name="username" autoCapitalize="none" autoComplete="off" required />
        <Field label="Senha" name="password" type="password" autoComplete="new-password" minLength={10} required />
        <Select label="Perfil" name="role" defaultValue="waiter">
          {ROLES.filter((r) => canAssign('owner', r)).map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
        </Select>
        <Button>Criar login</Button>
      </form>
      <ul className="space-y-4">
        {members.map((person) => (
          <li key={person.user_id} data-testid={`member-${person.username}`} className="space-y-3 rounded-lg border-2 border-black p-3">
            <p><strong>{person.username}</strong> · {ROLE_LABELS[person.role]}</p>
            {person.manageable && (
              <details>
                <summary className="min-h-12 cursor-pointer py-2 font-semibold underline">Senha e remoção</summary>
                <form action={resetPassword} className="mt-2 space-y-2">
                  {hidden}<input type="hidden" name="userId" value={person.user_id} />
                  <Field label="Nova senha" name="password" type="password" autoComplete="new-password" minLength={10} required />
                  <Button variant="secondary">Trocar senha</Button>
                </form>
                <form action={remove} className="mt-4">
                  {hidden}<input type="hidden" name="userId" value={person.user_id} />
                  <Button variant="secondary">Remover da equipe</Button>
                </form>
              </details>
            )}
          </li>
        ))}
      </ul>
      <Link className="underline" href={`/e/${place.id}`}>Voltar</Link>
    </Page>
  )
}
