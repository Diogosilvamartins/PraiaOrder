import { Atkinson_Hyperlegible, Bricolage_Grotesque } from 'next/font/google'
import { safeNext } from '@/auth/redirect'
import { PalettePicker } from '@/components/palette-picker'
import { Field, Notice } from '@/components/ui'
import { login } from './actions'
import { Beach } from './beach'
import { Submit } from './submit'

// Atkinson foi desenhada para leitura difícil, o caso de quem olha o celular no sol.
const body = Atkinson_Hyperlegible({ subsets: ['latin'], weight: ['400', '700'] })
const display = Bricolage_Grotesque({ subsets: ['latin'], weight: '800' })

const ERRORS: Record<string, string> = {
  invalid: 'Usuário ou senha incorretos.',
  locked: 'Muitas tentativas. Espere 15 minutos.',
  unavailable: 'O login está indisponível agora. Tente de novo em instantes.',
}

export default async function Entrar({ searchParams }: { searchParams: Promise<{ erro?: string; next?: string }> }) {
  const { erro, next } = await searchParams
  return (
    <div className={`${body.className} flex min-h-svh flex-col lg:flex-row`}>
      <header className="relative h-[clamp(11rem,34svh,19rem)] shrink-0 lg:h-auto lg:w-[56%]">
        <Beach />
        <p className={`${display.className} pointer-events-none absolute bottom-5 left-6 text-[2.5rem] leading-[0.92] lg:bottom-12 lg:left-12 lg:text-7xl`}>
          Praia<br />Order
        </p>
      </header>
      <main className="flex flex-1 items-start justify-center px-6 py-6 lg:items-center">
        <div className="w-full max-w-md space-y-5">
          <h1 className={`${display.className} text-3xl`}>Entrar</h1>
          <Notice message={erro ? ERRORS[erro] : undefined} />
          <form action={login} className="space-y-4">
            <input type="hidden" name="next" value={safeNext(next)} />
            <Field label="Usuário" name="username" autoComplete="username" autoCapitalize="none" required />
            <Field label="Senha" name="password" type="password" autoComplete="current-password" required />
            <Submit />
          </form>
          <p>Esqueceu a senha? Peça uma nova ao dono do estabelecimento.</p>
          <PalettePicker />
        </div>
      </main>
    </div>
  )
}
