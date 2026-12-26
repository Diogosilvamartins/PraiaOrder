'use client'
import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { usePoll } from '@/components/poll'
import { Button, Notice } from '@/components/ui'
import type { CustomerFeed } from '@/features/customer/session'

/** Chama o garçom, ou desfaz o chamado, e mantém a situação dos pedidos em dia. */
export function Waiter({ calling }: { calling: boolean }) {
  const router = useRouter()
  const rev = useRef<string | null>(null)
  const [state, setState] = useState<'idle' | 'sending' | 'failed'>('idle')

  usePoll<CustomerFeed>('/mesa/estado', (feed) => {
    // Também na primeira resposta: algo pode ter mudado entre a página e a consulta.
    if (feed.rev !== rev.current) router.refresh()
    rev.current = feed.rev
  })

  const ring = async (on: boolean) => {
    setState('sending')
    navigator.vibrate?.(30)
    try {
      const response = await fetch('/mesa/garcom', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }), signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) throw new Error(`http ${response.status}`)
      router.refresh()
      setState('idle')
    } catch {
      setState('failed')
    }
  }

  return (
    <div className="space-y-2">
      {calling ? (
        <div className="flex items-center gap-3 rounded-card border border-good bg-good-soft py-2 pr-2 pl-4 text-good">
          <Icon name="bell" className="size-6 shrink-0" />
          <strong role="status" className="min-w-0 flex-1">Garçom a caminho</strong>
          <Button type="button" variant="secondary" className="w-auto!" disabled={state === 'sending'} onClick={() => void ring(false)}>Cancelar</Button>
        </div>
      ) : (
        <Button type="button" variant="secondary" disabled={state === 'sending'} onClick={() => void ring(true)}>
          <Icon name="bell" className="size-5" />{state === 'sending' ? 'Chamando…' : 'Chamar garçom'}
        </Button>
      )}
      {state === 'failed' && <Notice message="Não deu para avisar o garçom. Toque de novo." />}
    </div>
  )
}
