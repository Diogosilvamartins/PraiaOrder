'use client'
import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import { usePoll } from '@/components/poll'
import { Button, Notice } from '@/components/ui'
import type { CustomerFeed } from '@/features/customer/session'

/** Chama o garçom e mantém a situação dos pedidos em dia. */
export function Waiter({ calling }: { calling: boolean }) {
  const router = useRouter()
  const rev = useRef<string | null>(null)
  const [state, setState] = useState<'idle' | 'sending' | 'failed'>('idle')

  usePoll<CustomerFeed>('/mesa/estado', (feed) => {
    // Também na primeira resposta: algo pode ter mudado entre a página e a consulta.
    if (feed.rev !== rev.current) router.refresh()
    rev.current = feed.rev
  })

  const call = async () => {
    setState('sending')
    navigator.vibrate?.(30)
    try {
      const response = await fetch('/mesa/garcom', {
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
    <div className="space-y-2">
      <Button type="button" variant="secondary" disabled={calling || state === 'sending'} onClick={() => void call()}>
        {calling ? 'Garçom chamado' : state === 'sending' ? 'Chamando…' : 'Chamar garçom'}
      </Button>
      {state === 'failed' && !calling && <Notice message="Não deu para chamar. Toque de novo." />}
    </div>
  )
}
