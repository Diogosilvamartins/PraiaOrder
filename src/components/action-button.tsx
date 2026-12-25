'use client'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { Button, type Variant } from './ui'

/** Muda o estado de um pedido ou chamada. Trava enquanto envia; sem resposta, deixa tentar de novo. */
export function ActionButton({ establishmentId, body, confirm, variant, label, children }: {
  establishmentId: string; body: Record<string, string | boolean>; confirm?: string; variant?: Variant; label?: string; children: string
}) {
  const router = useRouter()
  const [sending, setSending] = useState(false)
  const [refreshing, startRefresh] = useTransition()
  const [error, setError] = useState('')

  const send = async () => {
    if (confirm && !window.confirm(confirm)) return
    setSending(true)
    setError('')
    navigator.vibrate?.(30)
    try {
      const response = await fetch(`/e/${establishmentId}/acao`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
      })
      if (response.status === 401) return window.location.reload()
      if (!response.ok) throw new Error(`http ${response.status}`)
      const { result } = (await response.json()) as { result: string }
      // 'stale': alguém fez antes. Atualizar a tela já mostra isso.
      if (result === 'forbidden' || result === 'bad') setError('Você não pode fazer isso.')
      startRefresh(() => router.refresh())
    } catch {
      setError('Sem resposta. Toque de novo.')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="space-y-1">
      <Button type="button" variant={variant} aria-label={label} disabled={sending || refreshing} onClick={() => void send()}>
        {sending ? 'Enviando…' : children}
      </Button>
      {error && <p role="alert" className="text-base font-semibold text-price">{error}</p>}
    </div>
  )
}
