'use client'
import { useRouter } from 'next/navigation'
import { useRef, useState, useTransition } from 'react'
import { Button, Field } from '@/components/ui'
import { formatPrice, parsePrice, PRICE_INPUT } from '@/features/money'

const METHODS = [['cash', 'Dinheiro'], ['card', 'Cartão'], ['pix', 'Pix']] as const
const PARTS = [[1, 'Tudo'], [2, 'Metade'], [3, 'Um terço'], [0, 'Outro valor']] as const

/** Escolhe quanto (já vem "Tudo") e toca em como a pessoa pagou. */
export function Pay({ establishmentId, tabId, spot, paid, due }: {
  establishmentId: string; tabId: string; spot: string; paid: number; due: number
}) {
  const router = useRouter()
  const [part, setPart] = useState(1)
  const [typed, setTyped] = useState('')
  const [sending, setSending] = useState(false)
  const [refreshing, startRefresh] = useTransition()
  const [error, setError] = useState('')
  // A mesma chave para repetir o mesmo recebimento sem resposta; muda quando o que já foi pago muda.
  const attempt = useRef({ what: '', key: '' })
  const cents = part ? Math.ceil(due / part) : parsePrice(typed)

  const send = async (method: string, name: string) => {
    if (!cents || cents > due) return setError(`Digite um valor até ${formatPrice(due)}.`)
    if (!window.confirm(`Recebeu ${formatPrice(cents)} em ${name.toLowerCase()} de ${spot}?`)) return
    const what = `${paid}:${method}:${cents}`
    if (attempt.current.what !== what) attempt.current = { what, key: crypto.randomUUID() }
    setSending(true)
    setError('')
    try {
      const response = await fetch(`/e/${establishmentId}/acao`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'pay', id: tabId, method, cents, key: attempt.current.key }), signal: AbortSignal.timeout(10_000),
      })
      if (response.status === 401) return window.location.reload()
      if (!response.ok) throw new Error(`http ${response.status}`)
      const { result } = (await response.json()) as { result: string }
      if (result === 'forbidden') setError('Você não pode fazer isso.')
      if (result === 'bad') setError('Valor maior que o que falta. Confira e toque de novo.')
      attempt.current = { what: '', key: '' }
      setPart(1)
      setTyped('')
      startRefresh(() => router.refresh())
    } catch {
      setError('Sem resposta. Toque de novo: não registra duas vezes.')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="space-y-3">
      <div role="group" aria-label="Quanto" className="grid grid-cols-2 gap-2">
        {PARTS.map(([value, label]) => (
          <Button key={value} type="button" className="px-1!" variant={part === value ? 'primary' : 'secondary'} aria-pressed={part === value} onClick={() => setPart(value)}>{label}</Button>
        ))}
      </div>
      {part === 0 && <Field label="Valor recebido" value={typed} onChange={(e) => setTyped(e.target.value)} {...PRICE_INPUT} />}
      <p className="font-semibold">Receber {cents && cents <= due ? formatPrice(cents) : '...'} em:</p>
      <div className="grid grid-cols-3 gap-2">
        {METHODS.map(([method, name]) => (
          <Button key={method} type="button" className="px-1!" aria-label={`Receber em ${name.toLowerCase()} de ${spot}`} disabled={sending || refreshing} onClick={() => void send(method, name)}>{name}</Button>
        ))}
      </div>
      {error && <p role="alert" className="font-semibold text-price">{error}</p>}
    </div>
  )
}
