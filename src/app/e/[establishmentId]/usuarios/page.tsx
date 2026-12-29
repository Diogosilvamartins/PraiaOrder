import { canAssign, ROLE_LABELS, ROLES } from '@/auth/permissions'
import { ConfirmButton } from '@/components/confirm-button'
import { PanelPage } from '@/components/panel'
import { Sheet } from '@/components/sheet'
import { Badge, Button, Field, Notice, Select } from '@/components/ui'
import { MESSAGES } from '@/features/messages'
import { team } from '@/features/team/queries'
import { pageContext } from '../page-context'
import { changeRole, create, remove, resetPassword, setCancelPermission } from './actions'

export default async function Users({ params, searchParams }: {
  params: Promise<{ establishmentId: string }>; searchParams: Promise<{ m?: string }>
}) {
  const { user, place } = await pageContext(params, 'team.manage')
  const members = await team(user.id, place.id)
  const { m } = await searchParams
  const hidden = <input type="hidden" name="establishmentId" value={place.id} />
  const roles = ROLES.filter((r) => canAssign(place.role, r)).map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)

  return (
    <PanelPage
      title="Usuários" subtitle="Logins de quem trabalha aqui. Só o dono e o gerente abrem esta tela."
      actions={
        <Sheet trigger="Novo usuário" title="Novo usuário" variant="primary">
          <form action={create} className="card space-y-4">
            {hidden}
            <Field label="Usuário" name="username" autoCapitalize="none" autoComplete="off" minLength={3} maxLength={30} required />
            <Field label="Senha" name="password" type="password" autoComplete="new-password" minLength={10} required />
            <Select label="Função" name="role" defaultValue="waiter">{roles}</Select>
            <Button>Criar usuário</Button>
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
              <p className="min-w-0 truncate font-bold">{person.username}{person.user_id === user.id && ' (você)'}</p>
            </div>
            <p><Badge>{ROLE_LABELS[person.role]}</Badge></p>
            {(person.manageable || (place.role === 'owner' && !['owner', 'courier'].includes(person.role))) && (
              <div className="mt-auto">
                <Sheet trigger="Gerenciar" title={person.username ?? 'Usuário'} full>
                  {place.role === 'owner' && person.role !== 'courier' && (
                    <form action={setCancelPermission} className="card space-y-3">
                      {hidden}<input type="hidden" name="userId" value={person.user_id} />
                      <input type="hidden" name="allow" value={person.request_cancel ? 'no' : 'yes'} />
                      <h3 className="font-bold">Solicitar cancelamento de venda</h3>
                      <Badge tone={person.request_cancel ? 'good' : 'warn'}>{person.request_cancel ? 'Permitido' : 'Desativado'}</Badge>
                      <p>Enviar para análise da gestão. Essa permissão não autoriza cancelar ou estornar.</p>
                      <Button variant="secondary">{person.request_cancel ? 'Revogar permissão' : 'Permitir solicitação'}</Button>
                    </form>
                  )}
                  {person.manageable && (
                    <>
                      <form action={changeRole} className="card space-y-3">
                        {hidden}<input type="hidden" name="userId" value={person.user_id} />
                        <Select label="Função" name="role" defaultValue={person.role}>{roles}</Select>
                        <Button variant="secondary">Trocar função</Button>
                      </form>
                      <form action={resetPassword} className="card space-y-3">
                        {hidden}<input type="hidden" name="userId" value={person.user_id} />
                        <Field label="Nova senha" name="password" type="password" autoComplete="new-password" minLength={10} required />
                        <Button variant="secondary">Trocar senha</Button>
                      </form>
                      <form action={remove}>
                        {hidden}<input type="hidden" name="userId" value={person.user_id} />
                        <ConfirmButton variant="danger" confirm={`Remover ${person.username} da equipe?`}>Remover da equipe</ConfirmButton>
                      </form>
                    </>
                  )}
                </Sheet>
              </div>
            )}
          </li>
        ))}
      </ul>
    </PanelPage>
  )
}
