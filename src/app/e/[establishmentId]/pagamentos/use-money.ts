'use client'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import type { MoneyResult } from '@/features/online-payment/resolve'

/** Cobre o que a rota faz antes de responder: consultar o Mercado Pago, cancelar o Pix e conferir de novo. */
const WAIT_MS = 60_000

/** Envia uma ação financeira e atualiza a tela. `null`: não houve resposta, e não se sabe se a ação valeu. */
export function useMoney(establishmentId: string) {
  const router = useRouter()
  const [sending, setSending] = useState(false)
  const [refreshing, startRefresh] = useTransition()

  const send = async (body: Record<string, unknown>): Promise<MoneyResult | null> => {
    setSending(true)
    try {
      const response = await fetch(`/e/${establishmentId}/pagamentos/acao`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(WAIT_MS),
      })
      if (response.status === 401) { window.location.reload(); return null }
      if (!response.ok) throw new Error(`http ${response.status}`)
      return (await response.json()) as MoneyResult
    } catch {
      return null
    } finally {
      setSending(false)
      startRefresh(() => router.refresh())
    }
  }
  return { send, sending, busy: sending || refreshing }
}
