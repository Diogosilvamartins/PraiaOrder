'use client'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'

const ERRORS: Record<string, string> = {
  forbidden: 'Você não pode fazer isso.',
  bad: 'Você não pode fazer isso.',
  tab_open: 'Esta mesa tem comanda aberta.',
  called: 'Esta mesa está guardada para um grupo da espera.',
  delivery: 'Pedido de delivery. Continue na tela Entregas.',
  unpaid: 'Falta dizer como a pessoa pagou.',
  busy: 'A outra parte deste pedido já ficou pronta. Volte ela primeiro.',
}

/** Muda o estado de um pedido ou chamada. Trava enquanto envia; sem resposta, deixa tentar de novo. */
export function useAct(establishmentId: string) {
  const router = useRouter()
  const [sending, setSending] = useState(false)
  const [refreshing, startRefresh] = useTransition()
  const [error, setError] = useState('')

  const send = async (body: Record<string, string | boolean>, confirm?: string) => {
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
      setError(ERRORS[result] ?? '')
      startRefresh(() => router.refresh())
    } catch {
      setError('Sem resposta. Toque de novo.')
    } finally {
      setSending(false)
    }
  }
  return { send, sending, busy: sending || refreshing, error }
}
