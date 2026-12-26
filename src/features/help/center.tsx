'use client'
import Link from 'next/link'
import { useState } from 'react'
import type { MemberRole } from '@/auth/permissions'
import { Icon } from '@/components/icons'
import { buttonClass } from '@/components/ui'
import { clock, durationMs } from './clock'
import { helpFor } from './modules'
import { Player } from './player'
import { setHelpOff, useHelpOff } from './preference'

/** Lista de módulos e player. `welcome` diz se este perfil recebe a ajuda sozinha ao entrar. */
export function HelpCenter({ establishmentId, role, welcome }: { establishmentId: string; role: MemberRole | null; welcome: boolean }) {
  const modules = helpFor(role)
  const [chosen, setChosen] = useState(0)
  const off = useHelpOff()
  const current = modules[chosen]
  const next = modules[chosen + 1]
  if (!current) return null

  return (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-[19rem_minmax(0,1fr)] lg:items-start">
        <ul aria-label="Módulos" className="flex gap-3 overflow-x-auto p-1 lg:flex-col">
          {modules.map(({ module }, i) => (
            <li key={module.id} className="w-64 shrink-0 lg:w-full">
              <button
                type="button" aria-pressed={i === chosen} onClick={() => setChosen(i)}
                className={`card h-full w-full p-4! text-left transition active:scale-[0.98] ${i === chosen ? 'border-brand! ring-2 ring-brand' : 'hover:bg-brand-soft'}`}
              >
                <span className="flex items-center gap-2 text-base text-muted"><Icon name={module.icon} className="size-5 text-brand" />{clock(durationMs(module.scenes.length))}</span>
                <span className="block font-bold">{module.title}</span>
                <span className="block text-base text-muted">{module.summary}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="min-w-0 space-y-3">
          {/* A chave recomeça o player ao trocar de módulo. */}
          <Player key={current.module.id} module={current.module} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Link href={`/e/${establishmentId}${current.target.path && `/${current.target.path}`}`} className={buttonClass('primary')}>Abrir {current.target.label}</Link>
            {next && <button type="button" className={buttonClass('secondary')} onClick={() => setChosen(chosen + 1)}>Próximo: {next.module.title}</button>}
          </div>
        </div>
      </div>
      {welcome && (
        <label className="flex min-h-12 w-fit items-center gap-3">
          <input type="checkbox" className="size-7 accent-brand" checked={off} onChange={(event) => setHelpOff(event.target.checked)} />
          Não mostrar sozinho ao entrar neste aparelho
        </label>
      )}
    </div>
  )
}
