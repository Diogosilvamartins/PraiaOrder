'use client'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { Button, Notice } from '@/components/ui'
import { CANCEL_REASONS, type CancelStatus } from '@/features/orders/cancel'

const ERRORS: Record<string, string> = {
  out: 'O pedido já saiu para entrega. Fale com o estabelecimento.',
  stale: 'Este pedido já foi encerrado.',
  session: 'Sua sessão acabou. Leia o QR de novo.',
}

/** Ainda não confirmado e sem pagamento, cancela na hora. Depois, a equipe precisa autorizar. */
export function CancelOrder({ orderId, number, status, request, url }: { orderId: string; number: number; status: string; request: CancelStatus | null; url: string }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  if (status === 'delivered' || status === 'cancelled') return null
  if (request) {
    return <p role="status" className="font-semibold text-warn">{request === 'refused' ? 'O cancelamento não foi autorizado. O pedido continua na conta.' : 'Cancelamento pedido. Espere a equipe autorizar.'}</p>
  }

  const ask = async (reason: string) => {
    setSending(true)
    setError('')
    navigator.vibrate?.(30)
    try {
      const response = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderId, reason }), signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) throw new Error(`http ${response.status}`)
      const { result } = (await response.json()) as { result: string }
      if (result === 'ok' || result === 'cancelled') setOpen(false)
      else setError(ERRORS[result] ?? 'Não deu para cancelar. Toque de novo.')
      router.refresh()
    } catch {
      setError('Sem resposta. Toque de novo.')
    } finally {
      setSending(false)
    }
  }

  if (!open) {
    return <button type="button" aria-label={`Cancelar o pedido ${number}`} onClick={() => setOpen(true)} className="min-h-12 font-bold text-price underline">Cancelar pedido</button>
  }
  return (
    <div role="group" aria-label={`Por que cancelar o pedido ${number}?`} className="space-y-2">
      <p className="font-semibold">Por que cancelar? O pedido inteiro sai.</p>
      <div className="grid grid-cols-2 gap-2">
        {Object.entries(CANCEL_REASONS).map(([reason, label]) => (
          <Button key={reason} type="button" variant="danger" className="px-2!" disabled={sending} onClick={() => void ask(reason)}>{label}</Button>
        ))}
        <Button type="button" variant="secondary" disabled={sending} onClick={() => setOpen(false)}>Não cancelar</Button>
      </div>
      {error && <Notice message={error} />}
    </div>
  )
}
