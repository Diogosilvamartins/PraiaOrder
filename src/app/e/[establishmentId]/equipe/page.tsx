import { notFound } from 'next/navigation'
import { can, canAssign, ROLE_LABELS, ROLES } from '@/auth/permissions'
import { requireUser } from '@/auth/session'
import { ConfirmButton } from '@/components/confirm-button'
import { PanelPage } from '@/components/panel'
import { Sheet } from '@/components/sheet'
import { Badge, Button, Field, Notice, Select } from '@/components/ui'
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
    <PanelPage
      title="Equipe" subtitle="Logins de quem trabalha aqui"
      actions={
        <Sheet trigger="Novo login" title="Novo login" variant="primary">
          <form action={create} className="card space-y-4">
            {hidden}
            <Field label="Usuário" name="username" autoCapitalize="none" autoComplete="off" minLength={3} maxLength={30} required />
            <Field label="Senha" name="password" type="password" autoComplete="new-password" minLength={10} required />
            <Select label="Perfil" name="role" defaultValue="waiter">
              {ROLES.filter((r) => canAssign('owner', r)).map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
            </Select>
            <Button>Criar login</Button>
          </form>
        </Sheet>
      }
    >
      <Notice message={m ? MESSAGES[m] : undefined} good={m === 'ok'} />
      <ul className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {members.map((person) => (
          <li key={person.user_id} data-testid={`member-${person.username}`} className="card flex flex-col gap-3">
            <div className="flex items-center gap-3">
              <span aria-hidden="true" className="flex size-12 shrink-0 items-center justify-center rounded-full bg-brand-soft font-display text-xl font-bold text-brand-deep">{person.username?.[0]?.toUpperCase()}</span>
              <p className="min-w-0 truncate font-bold">{person.username}</p>
            </div>
            <p><Badge>{ROLE_LABELS[person.role]}</Badge></p>
            {person.manageable && (
              <div className="mt-auto">
                <Sheet trigger="Senha e remoção" title={person.username ?? 'Login'} full>
                  <form action={resetPassword} className="card space-y-3">
                    {hidden}<input type="hidden" name="userId" value={person.user_id} />
                    <Field label="Nova senha" name="password" type="password" autoComplete="new-password" minLength={10} required />
                    <Button variant="secondary">Trocar senha</Button>
                  </form>
                  <form action={remove}>
                    {hidden}<input type="hidden" name="userId" value={person.user_id} />
                    <ConfirmButton variant="danger" confirm={`Remover ${person.username} da equipe?`}>Remover da equipe</ConfirmButton>
                  </form>
                </Sheet>
              </div>
            )}
          </li>
        ))}
      </ul>
    </PanelPage>
  )
}
