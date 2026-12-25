'use client'
import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'
import { Button, Field, Notice } from '@/components/ui'
import type { CustomerTab } from '@/features/customer/session'
import { formatPrice } from '@/features/money'

const PARTS = [[1, 'Tudo'], [2, 'Metade'], [3, 'Um terço']] as const
const ERRORS: Record<string, string> = {
  invalid: 'Confira o e-mail.',
  waiting: 'Outra pessoa daqui está pagando agora. Espere um pouco ou chame o garçom.',
  too_many: 'Muitas tentativas seguidas. Chame o garçom.',
  off: 'O Pix pelo celular está desligado. Chame o garçom.',
}

/** Gera o Pix copia e cola. A confirmação chega sozinha pela consulta periódica da página. */
export function Pix({ due, charge }: { due: number; charge: CustomerTab['charge'] }) {
  const router = useRouter()
  const [parts, setParts] = useState(1)
  const [again, setAgain] = useState(false)
  const [sending, setSending] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')

  const start = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const email = String(new FormData(event.currentTarget).get('email')).trim()
    setSending(true)
    setError('')
    navigator.vibrate?.(30)
    try {
      const response = await fetch('/mesa/pix', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parts, email }), signal: AbortSignal.timeout(20_000),
      })
      if (!response.ok) throw new Error(`http ${response.status}`)
      const { result } = (await response.json()) as { result: string }
      if (result === 'failed') setError('Não deu para gerar o Pix. Toque de novo ou chame o garçom.')
      else if (ERRORS[result]) setError(ERRORS[result])
      else setAgain(false)
      setCopied(false)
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

  if (charge && !again) {
    return (
      <div className="space-y-3 rounded-control bg-brand-soft p-4">
        <p className="font-bold">Pix de {formatPrice(charge.cents)}</p>
        <Button type="button" onClick={() => void copy(charge.code)}>{copied ? 'Código copiado' : 'Copiar código Pix'}</Button>
        <p className="max-h-24 overflow-y-auto break-all select-all text-base" data-testid="pix-code">{charge.code}</p>
        <p>Cole no aplicativo do seu banco, em Pix copia e cola. Vale por 30 minutos, e esta tela avisa quando o pagamento cair.</p>
        {error && <Notice message={error} />}
        <Button type="button" variant="secondary" onClick={() => { setAgain(true); setError('') }}>Pagar outro valor</Button>
      </div>
    )
  }
  return (
    <form onSubmit={(event) => void start(event)} className="space-y-3">
      <div role="group" aria-label="Quanto pagar" className="grid grid-cols-3 gap-2">
        {PARTS.map(([value, label]) => (
          <Button key={value} type="button" className="px-1!" variant={parts === value ? 'primary' : 'secondary'} aria-pressed={parts === value} onClick={() => setParts(value)}>{label}</Button>
        ))}
      </div>
      <Field label="Seu e-mail (o Mercado Pago exige)" name="email" type="email" autoComplete="email" inputMode="email" maxLength={200} required />
      <Button disabled={sending}>{sending ? 'Gerando…' : `Pagar ${formatPrice(Math.ceil(due / parts))} com Pix`}</Button>
      {error && <Notice message={error} />}
    </form>
  )
}
