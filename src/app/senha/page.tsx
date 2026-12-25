import Link from 'next/link'
import { requireUser } from '@/auth/session'
import { Button, Field, Notice, Page } from '@/components/ui'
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
    <Page title="Trocar minha senha">
      <Notice message={m ? MESSAGES[m] : undefined} />
      <form action={changePassword} className="space-y-4">
        <Field label="Senha atual" name="current" type="password" autoComplete="current-password" required />
        <Field label="Senha nova" name="next" type="password" autoComplete="new-password" minLength={10} required />
        <Button>Trocar senha</Button>
      </form>
      <Link className="underline" href="/">Voltar</Link>
    </Page>
  )
}
