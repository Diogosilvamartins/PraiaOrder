'use client'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { Button, Notice } from '@/components/ui'
import type { CustomerTab } from '@/features/customer/session'
import { formatPrice } from '@/features/money'
import { Pix } from './pix'

/** A conta do local, somando os pedidos de todos que estão nele. */
export function Bill({ tab }: { tab: CustomerTab }) {
  const router = useRouter()
  const [state, setState] = useState<'idle' | 'sending' | 'failed'>('idle')

  const ask = async () => {
    setState('sending')
    navigator.vibrate?.(30)
    try {
      const response = await fetch('/mesa/conta', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) throw new Error(`http ${response.status}`)
      router.refresh()
      setState('idle')
    } catch {
      setState('failed')
    }
  }

  return (
    <section aria-labelledby="bill" className="card space-y-3">
      <h2 id="bill" className="text-2xl font-bold">Sua conta</h2>
      <dl className="space-y-1">
        <div className="flex justify-between gap-3"><dt>Pedidos</dt><dd>{formatPrice(tab.subtotal)}</dd></div>
        {tab.service > 0 && <div className="flex justify-between gap-3"><dt>Taxa de serviço (opcional)</dt><dd>{formatPrice(tab.service)}</dd></div>}
        {tab.paid > 0 && <div className="flex justify-between gap-3"><dt>Já pago</dt><dd>{formatPrice(tab.paid)}</dd></div>}
        <div className="flex justify-between gap-3 text-2xl font-bold"><dt>Falta</dt><dd>{formatPrice(Math.max(0, tab.total - tab.paid))}</dd></div>
      </dl>
      {tab.pix && tab.total > tab.paid && <Pix due={tab.total - tab.paid} charge={tab.charge} />}
      <Button type="button" variant={tab.pix ? 'secondary' : 'primary'} disabled={tab.billRequested || state === 'sending'} onClick={() => void ask()}>
        {tab.billRequested ? 'Conta pedida' : state === 'sending' ? 'Pedindo…' : tab.pix ? 'Pagar com o garçom' : 'Pedir a conta'}
      </Button>
      {state === 'failed' && !tab.billRequested && <Notice message="Não deu para pedir. Toque de novo." />}
    </section>
  )
}
