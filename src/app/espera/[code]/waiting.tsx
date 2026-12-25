'use client'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { usePoll } from '@/components/poll'
import { Button, Notice } from '@/components/ui'
import { useSound } from '@/components/use-sound'
import type { QueueEntry } from '@/features/queue/queue'

const RING_EVERY_MS = 4_000
const MAX_RINGS = 45 // uns três minutos

/** O lugar na fila. Quando a mesa sai, toca até a pessoa dizer que viu. */
export function Waiting({ code, entry }: { code: string; entry: QueueEntry }) {
  const router = useRouter()
  const { ready, play } = useSound()
  const seen = useRef('')
  const [acked, setAcked] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [error, setError] = useState('')
  const ringing = entry.status === 'called' && !acked

  const offline = usePoll<{ entry: QueueEntry | null }>(`/espera/${code}/estado`, (data) => {
    const now = JSON.stringify(data.entry)
    if (now !== (seen.current || JSON.stringify(entry))) router.refresh()
    seen.current = now
  })

  // `ready` na lista: se o som foi liberado depois da chamada, toca na hora.
  useEffect(() => {
    if (!ringing) return
    let rings = 1
    play()
    const timer = setInterval(() => { if (rings++ < MAX_RINGS) play(); else clearInterval(timer) }, RING_EVERY_MS)
    return () => clearInterval(timer)
  }, [ringing, ready, play])

  const leave = async () => {
    if (!window.confirm('Sair da fila? Você perde o seu lugar.')) return
    setLeaving(true)
    setError('')
    try {
      const response = await fetch(`/espera/${code}/sair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10_000) })
      if (!response.ok) throw new Error(`http ${response.status}`)
      router.refresh()
    } catch {
      setError('Sem resposta. Toque de novo.')
    } finally { setLeaving(false) }
  }

  if (entry.status === 'seated') return <Notice good message={`Bom proveito, ${entry.name}! Para pedir, leia o QR da mesa.`} />
  if (entry.status === 'cancelled') return <Notice message="Você saiu da fila. Se ainda quiser uma mesa, entre de novo." />
  return (
    <section aria-label="Seu lugar na fila" className={`card space-y-4 text-center shadow-raised ${entry.status === 'called' ? 'border-4 border-good! bg-good-soft!' : ''}`}>
      <div role="status" className="space-y-2">
        {entry.status === 'called' ? (
          <>
            <p className="font-display text-3xl font-bold text-good">{entry.spot ? 'Sua mesa está pronta!' : 'Chegou a sua vez!'}</p>
            <p className="text-2xl font-bold">{entry.spot ?? 'Fale com alguém da equipe.'}</p>
          </>
        ) : (
          <>
            <p>{entry.name}, você é o número</p>
            <p className="font-display text-7xl font-bold">{entry.ahead + 1}</p>
            <p>da fila, para {entry.party} {entry.party === 1 ? 'pessoa' : 'pessoas'}.</p>
          </>
        )}
      </div>
      {ringing && <Button type="button" onClick={() => setAcked(true)}>Já vi, estou indo</Button>}
      {entry.status === 'waiting' && (
        <p className={`font-semibold ${ready ? 'text-good' : 'text-warn'}`}>
          {ready ? 'Som ligado. Deixe esta tela aberta: ela toca quando a mesa sair.' : 'Toque na tela para ligar o som do aviso.'}
        </p>
      )}
      {offline && <Notice message="Sem conexão. Tentando de novo." />}
      <Button type="button" variant="secondary" disabled={leaving} onClick={() => void leave()}>{leaving ? 'Saindo…' : 'Sair da fila'}</Button>
      {error && <p role="alert" className="font-semibold text-price">{error}</p>}
    </section>
  )
}
