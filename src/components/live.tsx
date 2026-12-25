'use client'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import type { Feed } from '@/features/service/staff'
import { usePoll } from './poll'
import { Notice } from './ui'

/** Três bipes. O navegador só deixa tocar depois de um toque da pessoa. */
function beep(audio: AudioContext) {
  for (const at of [0, 0.25, 0.5]) {
    const tone = audio.createOscillator()
    const volume = audio.createGain()
    tone.frequency.value = 880
    volume.gain.setValueAtTime(0.6, audio.currentTime + at)
    volume.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + at + 0.2)
    tone.connect(volume).connect(audio.destination)
    tone.start(audio.currentTime + at)
    tone.stop(audio.currentTime + at + 0.2)
  }
}

/** Mantém as telas da equipe em dia e avisa o que chegou. Fica no layout: vale em qualquer página. */
export function Live({ establishmentId }: { establishmentId: string }) {
  const router = useRouter()
  const audio = useRef<AudioContext | null>(null)
  const last = useRef<{ rev: string; alerts: Set<string> } | null>(null)
  const [sound, setSound] = useState(false)

  const offline = usePoll<Feed>(`/e/${establishmentId}/novidades`, ({ rev, alerts }) => {
    const before = last.current
    last.current = { rev, alerts: new Set([...(before?.alerts ?? []), ...alerts]) }
    // A primeira resposta redesenha uma vez: algo pode ter chegado entre a página e a consulta.
    if (!before) return router.refresh()
    if (alerts.some((key) => !before.alerts.has(key))) {
      if (audio.current) beep(audio.current)
      navigator.vibrate?.([200, 100, 200])
    }
    if (rev !== before.rev) router.refresh()
  })

  // O primeiro toque em qualquer lugar já libera o som: não é um clique a mais.
  useEffect(() => {
    const enable = () => {
      if (audio.current) return
      audio.current = new AudioContext()
      setSound(true)
    }
    window.addEventListener('pointerdown', enable, { once: true })
    window.addEventListener('keydown', enable, { once: true })
    return () => { window.removeEventListener('pointerdown', enable); window.removeEventListener('keydown', enable) }
  }, [])

  return (
    <div className="mx-auto max-w-7xl space-y-3 px-4 pt-4 md:px-6 lg:px-10 print:hidden">
      {offline && <Notice message="Sem conexão. Tentando de novo; o que está na tela pode estar desatualizado." />}
      <p className={`text-base font-semibold ${sound ? 'text-good' : 'text-warn'}`}>
        {sound ? 'Som ligado. Deixe esta tela aberta para ouvir os avisos.' : 'Toque em qualquer lugar para ligar o som dos avisos.'}
      </p>
    </div>
  )
}
