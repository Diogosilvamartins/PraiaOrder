'use client'
import { useRouter } from 'next/navigation'
import { useRef, useState, type SyntheticEvent } from 'react'
import { Party } from '@/components/party'
import { Button, Field, Notice } from '@/components/ui'
import { parseWhatsapp } from '@/features/customer/identity'
import { useSavedIdentity } from '@/features/customer/saved-identity'
import { PrivacyNote } from '@/features/privacy/note'

const ERRORS: Record<string, string> = {
  invalid: 'Confira o nome e o WhatsApp com DDD, como (73) 99999-0000.',
  busy: 'Muita gente entrou agora. Fale com alguém da equipe.',
  gone: 'Este código não vale mais. Fale com alguém da equipe.',
}

export function Join({ code }: { code: string }) {
  const router = useRouter()
  const { saved, name, whatsapp, save } = useSavedIdentity()
  // A mesma chave até dar certo: tentar de novo com internet ruim não entra duas vezes.
  const key = useRef('')
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle')
  const [error, setError] = useState<string>()

  const submit = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const input = { name: String(form.get('name')), whatsapp: String(form.get('whatsapp')) }
    if (!parseWhatsapp(input.whatsapp)) return setError(ERRORS.invalid)
    key.current ||= crypto.randomUUID()
    setState('sending')
    setError(undefined)
    try {
      const response = await fetch(`/espera/${code}/entrar`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ ...input, party: form.get('party'), key: key.current }),
      })
      if (!response.ok) throw new Error(`http ${response.status}`)
      const { result } = (await response.json()) as { result: string }
      if (result !== 'ok') {
        setState('idle')
        return setError(ERRORS[result])
      }
      save(input)
      setState('done')
      router.refresh()
    } catch {
      setState('idle')
      setError('Sem resposta. Toque de novo: não entra duas vezes na fila.')
    }
  }

  return (
    <form key={saved} onSubmit={(event) => void submit(event)} className="card space-y-5 shadow-raised">
      <h2 className="text-2xl font-bold">Entrar na fila</h2>
      <Party />
      <Field label="Nome" name="name" autoComplete="name" autoCapitalize="words" enterKeyHint="next" defaultValue={name} minLength={2} maxLength={60} required />
      <Field label="WhatsApp" name="whatsapp" type="tel" inputMode="tel" autoComplete="tel" enterKeyHint="go" placeholder="(73) 99999-0000" defaultValue={whatsapp} maxLength={30} required />
      <Notice message={error} />
      <Button disabled={state !== 'idle'}>{state === 'idle' ? 'Entrar na fila' : 'Entrando…'}</Button>
      <p className="text-base text-muted">O estabelecimento usa seus dados só para avisar da mesa, e eles são apagados um dia depois.</p>
      <PrivacyNote />
    </form>
  )
}
