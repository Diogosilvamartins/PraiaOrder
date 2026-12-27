'use client'
import { useRouter } from 'next/navigation'
import { useRef } from 'react'
import type { Feed } from '@/features/service/staff'
import { usePoll } from './poll'
import { OfflineWorker } from './offline-worker'
import { PushToggle } from './push-toggle'
import { Notice } from './ui'
import { useSound } from './use-sound'

/** Mantém as telas da equipe em dia e avisa o que chegou. Fica no layout: vale em qualquer página. */
export function Live({ establishmentId }: { establishmentId: string }) {
  const router = useRouter()
  const last = useRef<{ rev: string; alerts: Set<string> } | null>(null)
  const { ready: sound, play } = useSound()

  const offline = usePoll<Feed>(`/e/${establishmentId}/novidades`, ({ rev, alerts }) => {
    const before = last.current
    last.current = { rev, alerts: new Set([...(before?.alerts ?? []), ...alerts]) }
    // A primeira resposta redesenha uma vez: algo pode ter chegado entre a página e a consulta.
    if (!before) return router.refresh()
    if (alerts.some((key) => !before.alerts.has(key))) play()
    if (rev !== before.rev) router.refresh()
  })

  return (
    <div className="mx-auto max-w-7xl space-y-3 px-4 pt-4 md:px-6 lg:px-10 print:hidden">
      {offline && <Notice message="Sem conexão. Tentando de novo; o que está na tela pode estar desatualizado." />}
      <p className={`text-base font-semibold ${sound ? 'text-good' : 'text-warn'}`}>
        {sound ? 'Som ligado. Deixe esta tela aberta para ouvir os avisos.' : 'Toque em qualquer lugar para ligar o som dos avisos.'}
      </p>
      <PushToggle establishmentId={establishmentId} />
      <OfflineWorker />
    </div>
  )
}
