import { requireUser } from '@/auth/session'
import { PanelPage } from '@/components/panel'
import { Button, Field, Notice } from '@/components/ui'
import { changePassword } from './actions'

const MESSAGES: Record<string, string> = {
  ok: 'Senha trocada.',
  invalid: 'A senha nova precisa de 10 caracteres ou mais, sem o seu usuário e fora das óbvias.',
  wrong_current: 'A senha atual não confere.',
  locked: 'Muitas tentativas. Espere 15 minutos.',
  unavailable: 'Não foi possível conferir a senha agora. Tente de novo.',
  failed: 'Não foi possível trocar a senha.',
}

export default async function Password({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  await requireUser()
  const { m } = await searchParams
  return (
    <PanelPage title="Trocar minha senha" narrow>
      <Notice message={m ? MESSAGES[m] : undefined} good={m === 'ok'} />
      <form action={changePassword} className="card space-y-4">
        <Field label="Senha atual" name="current" type="password" autoComplete="current-password" required />
        <Field label="Senha nova" name="next" type="password" autoComplete="new-password" minLength={10} required />
        <Button>Trocar senha</Button>
      </form>
    </PanelPage>
  )
}
