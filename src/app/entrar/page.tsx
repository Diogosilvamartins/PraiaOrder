import { safeNext } from '@/auth/redirect'
import { Button, Field, Notice, Page } from '@/components/ui'
import { login } from './actions'

const ERRORS: Record<string, string> = {
  invalid: 'Usuário ou senha incorretos.',
  locked: 'Muitas tentativas. Espere 15 minutos.',
  unavailable: 'O login está indisponível agora. Tente de novo em instantes.',
}

export default async function Entrar({ searchParams }: { searchParams: Promise<{ erro?: string; next?: string }> }) {
  const { erro, next } = await searchParams
  return (
    <Page title="Entrar">
      <Notice message={erro ? ERRORS[erro] : undefined} />
      <form action={login} className="space-y-4">
        <input type="hidden" name="next" value={safeNext(next)} />
        <Field label="Usuário" name="username" autoComplete="username" autoCapitalize="none" required />
        <Field label="Senha" name="password" type="password" autoComplete="current-password" required />
        <Button>Entrar</Button>
      </form>
      <p>Esqueceu a senha? Peça uma nova ao dono do estabelecimento.</p>
    </Page>
  )
}
