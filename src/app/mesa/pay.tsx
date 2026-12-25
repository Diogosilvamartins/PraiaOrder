'use client'
import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'
import { Button, Field, LinkButton, Notice } from '@/components/ui'
import type { CustomerTab } from '@/features/customer/session'
import { formatPrice } from '@/features/money'

const PARTS = [[1, 'Tudo'], [2, 'Metade'], [3, 'Um terço']] as const
const ERRORS: Record<string, string> = {
  invalid: 'Confira o e-mail.',
  waiting: 'Outra pessoa daqui está pagando agora. Espere um pouco ou chame o garçom.',
  too_many: 'Muitas tentativas seguidas. Chame o garçom.',
  off: 'O pagamento pelo celular está desligado. Chame o garçom.',
}

/** Pix copia e cola aqui mesmo, ou cartão na página do Mercado Pago. A confirmação chega sozinha pela consulta periódica da página. */
export function Pay({ due, charge }: { due: number; charge: CustomerTab['charge'] }) {
  const router = useRouter()
  const [parts, setParts] = useState(1)
  const [again, setAgain] = useState(false)
  const [sending, setSending] = useState<'pix' | 'card' | null>(null)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')

  const start = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const email = String(new FormData(event.currentTarget).get('email')).trim()
    const kind = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'card' ? 'card' : 'pix'
    setSending(kind)
    setError('')
    navigator.vibrate?.(30)
    try {
      const response = await fetch('/mesa/pagar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, parts, email }), signal: AbortSignal.timeout(20_000),
      })
      if (!response.ok) throw new Error(`http ${response.status}`)
      const { result, url } = (await response.json()) as { result: string; url?: string }
      if (result === 'ok' && url) return window.location.assign(url)
      if (result === 'failed') setError('Não deu para gerar o pagamento. Toque de novo ou chame o garçom.')
      else if (result === 'refused') {
        setError(kind === 'pix' ? 'O Mercado Pago recusou o Pix. Pague com cartão ou chame o garçom.' : 'O Mercado Pago recusou o cartão. Pague com Pix ou chame o garçom.')
      } else if (ERRORS[result]) setError(ERRORS[result])
      else { setAgain(false); setParts(1) }
      setCopied(false)
      router.refresh()
    } catch {
      setError('Sem resposta. Toque de novo.')
    } finally {
      setSending(null)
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

  if (charge?.kind === 'card' && !again) {
    return (
      <div className="space-y-3 rounded-control bg-brand-soft p-4">
        <p className="font-bold">Cartão, {formatPrice(charge.cents)}</p>
        <p>Já pagou? Espere aqui: esta tela avisa quando o Mercado Pago confirmar. Não pague de novo.</p>
        <LinkButton href={charge.url}>Voltar ao cartão</LinkButton>
        <Button type="button" variant="secondary" onClick={() => { setAgain(true); setError('') }}>Pagar de outro jeito</Button>
      </div>
    )
  }
  if (charge?.kind === 'pix' && !again) {
    return (
      <div className="space-y-3 rounded-control bg-brand-soft p-4">
        <p className="font-bold">Pix de {formatPrice(charge.cents)}</p>
        <Button type="button" onClick={() => void copy(charge.code)}>{copied ? 'Código copiado' : 'Copiar código Pix'}</Button>
        <p className="max-h-24 overflow-y-auto break-all select-all text-base" data-testid="pix-code">{charge.code}</p>
        <p>Cole no aplicativo do seu banco, em Pix copia e cola. Vale por 30 minutos, e esta tela avisa quando o pagamento cair.</p>
        {error && <Notice message={error} />}
        <Button type="button" variant="secondary" onClick={() => { setAgain(true); setError('') }}>Pagar de outro jeito</Button>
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
      <p className="font-semibold">Pagar {formatPrice(Math.ceil(due / parts))} com:</p>
      <div className="grid grid-cols-2 gap-2">
        <Button name="kind" value="pix" disabled={sending !== null}>{sending === 'pix' ? 'Gerando…' : 'Pix'}</Button>
        <Button name="kind" value="card" disabled={sending !== null}>{sending === 'card' ? 'Abrindo…' : 'Cartão'}</Button>
      </div>
      <p className="text-base text-muted">O cartão é pago na página segura do Mercado Pago, à vista. No débito, ele aceita Elo e o virtual da Caixa.</p>
      {error && <Notice message={error} />}
    </form>
  )
}
