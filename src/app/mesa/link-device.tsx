'use client'
import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'
import { Button, Field, Notice } from '@/components/ui'
import type { CustomerTab } from '@/features/customer/session'

/** O código vai no corpo: nunca no endereço, que passa por logs e histórico. */
async function send(code?: string) {
  const response = await fetch('/mesa/pagar/vinculo', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }), signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`http ${response.status}`)
  return (await response.json()) as { result: string; code?: string; until?: string }
}

/** O que aconteceu com o código, para quem o gerou. */
const NOTES: Partial<Record<NonNullable<CustomerTab['link']>['state'], string>> = {
  used: 'Outro aparelho foi ligado a este pagamento.',
  errors: 'O código foi cancelado depois de 5 tentativas erradas. Gere outro.',
  expired: 'O código venceu. Gere outro.',
  limit: 'Muitas tentativas erradas neste pagamento. Espere 10 minutos para gerar outro código.',
}

/** No aparelho que começou o pagamento: o código para continuar em outro (UI-11). */
export function LinkDevice({ link }: { link: NonNullable<CustomerTab['link']> }) {
  const router = useRouter()
  const [made, setMade] = useState<{ code: string; until: string } | null>(null)
  const [sending, setSending] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  // Logo depois de gerar, a situação ainda pode ser a do código anterior.
  const current = !made || link.id === made.code.replaceAll('-', '').slice(0, 8)
  const note = current ? NOTES[link.state] : undefined
  const shown = made && (!current || link.state === 'active') ? made : null

  const generate = async () => {
    setSending(true)
    setError('')
    setCopied(false)
    try {
      const answer = await send()
      // Recusado: o motivo vem com a leitura nova da conta.
      setMade(answer.result === 'ok' ? { code: answer.code!, until: answer.until! } : null)
      router.refresh()
    } catch {
      setError('Sem resposta. Toque de novo.')
    } finally {
      setSending(false)
    }
  }
  const copy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
    } catch {
      setError('Não deu para copiar. Toque e segure no código para copiar.')
    }
  }

  return (
    <div className="space-y-3 rounded-control border border-line p-4">
      {shown && (
        <>
          <p className="font-bold">Digite este código no outro aparelho, depois de ler o QR da mesa:</p>
          <p className="break-all font-mono text-xl font-bold select-all" data-testid="link-code">{shown.code}</p>
          <p className="text-base">Vale até {shown.until}, para um só aparelho. Ele mostra este pagamento, mas não cancela.</p>
          <Button type="button" variant="secondary" onClick={() => void copy(shown.code)}>{copied ? 'Código copiado' : 'Copiar código de vínculo'}</Button>
        </>
      )}
      {note && <p role="status">{note}</p>}
      <Button type="button" variant="secondary" disabled={sending} onClick={() => void generate()}>
        {made || link.state !== 'none' ? 'Gerar outro código' : 'Continuar em outro aparelho'}
      </Button>
      {(made || link.state === 'active') && <p className="text-base text-muted">Gerar outro faz este deixar de valer.</p>}
      {error && <Notice message={error} />}
    </div>
  )
}

const REFUSALS: Record<string, string> = {
  invalid: 'Código não aceito. Confira o que digitou ou gere outro no primeiro aparelho.',
  too_many: 'Muitas tentativas neste aparelho. Espere 10 minutos.',
  session: 'Leia o QR da mesa de novo.',
}

/** No segundo aparelho: digitar o código para ver o pagamento começado no primeiro. */
export function EnterCode() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [code, setCode] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  const link = async (event: FormEvent) => {
    event.preventDefault()
    setSending(true)
    setError('')
    try {
      const { result } = await send(code)
      if (result === 'ok') router.refresh()
      else setError(REFUSALS[result] ?? REFUSALS.invalid)
    } catch {
      setError('Sem resposta. Toque de novo.')
    } finally {
      setSending(false)
    }
  }

  if (!open) return <Button type="button" variant="secondary" onClick={() => setOpen(true)}>Tenho o código do outro aparelho</Button>
  return (
    <form onSubmit={(event) => void link(event)} className="space-y-3">
      <Field label="Código do outro aparelho" value={code} onChange={(event) => setCode(event.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={80} required />
      <Button type="submit" disabled={sending}>{sending ? 'Ligando…' : 'Ligar este aparelho'}</Button>
      {error && <Notice message={error} />}
    </form>
  )
}
