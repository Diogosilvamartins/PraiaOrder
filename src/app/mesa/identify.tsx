'use client'
import { useRouter } from 'next/navigation'
import { useState, useSyncExternalStore, type SyntheticEvent } from 'react'
import { Button, Field, Notice } from '@/components/ui'
import { parseWhatsapp } from '@/features/customer/identity'

const KEY = 'praia-cliente'
const ERRORS: Record<string, string> = {
  invalid: 'Confira o nome e o WhatsApp com DDD, como (73) 99999-0000.',
  session: 'Sua sessão acabou. Leia o QR de novo.',
}

// Navegação privada pode bloquear o armazenamento: aí só não vem preenchido.
const read = () => { try { return localStorage.getItem(KEY) ?? '' } catch { return '' } }
function parse(saved: string): { name?: string; whatsapp?: string } {
  try { return JSON.parse(saved || '{}') } catch { return {} }
}

/** Primeira tela depois do QR. Na próxima visita, no mesmo aparelho, já vem preenchida. */
export function Identify() {
  const router = useRouter()
  const saved = useSyncExternalStore(() => () => {}, read, () => '')
  const { name, whatsapp } = parse(saved)
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle')
  const [error, setError] = useState<string>()

  const submit = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const input = { name: String(form.get('name')), whatsapp: String(form.get('whatsapp')) }
    if (!parseWhatsapp(input.whatsapp)) return setError(ERRORS.invalid)
    setState('sending')
    setError(undefined)
    try {
      const response = await fetch('/mesa/cliente', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) throw new Error(`http ${response.status}`)
      const { result } = (await response.json()) as { result: string }
      if (result !== 'ok') {
        setState('idle')
        return setError(ERRORS[result])
      }
      try { localStorage.setItem(KEY, JSON.stringify(input)) } catch { /* sem armazenamento, digita de novo na próxima */ }
      // Continua travado até o cardápio chegar.
      setState('done')
      router.refresh()
    } catch {
      setState('idle')
      setError('Sem resposta. Toque de novo.')
    }
  }

  return (
    <form key={saved} onSubmit={(event) => void submit(event)} className="card mx-auto max-w-md space-y-4 shadow-raised">
      <h2 className="text-2xl font-bold">Quem está pedindo?</h2>
      <Field label="Nome" name="name" autoComplete="name" autoCapitalize="words" enterKeyHint="next" defaultValue={name} minLength={2} maxLength={60} required />
      <Field label="WhatsApp" name="whatsapp" type="tel" inputMode="tel" autoComplete="tel" enterKeyHint="go" placeholder="(73) 99999-0000" defaultValue={whatsapp} maxLength={30} required />
      <Notice message={error} />
      <Button disabled={state !== 'idle'}>{state === 'idle' ? 'Ver o cardápio' : 'Abrindo…'}</Button>
      <p className="text-base text-muted">O estabelecimento usa seus dados só para falar com você sobre o pedido.</p>
    </form>
  )
}
