'use client'
import { useEffect, useId, useRef, useState } from 'react'
import type { HiddenAreas, MemberRole } from '@/auth/permissions'
import { Icon } from '@/components/icons'
import { HelpCenter } from './center'
import { takeWelcome } from './preference'

/** Abre a ajuda sozinha no Início, uma vez por visita, até a pessoa desligar. */
export function Welcome({ establishmentId, role, hidden }: { establishmentId: string; role: MemberRole; hidden: HiddenAreas }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  const heading = useId()

  useEffect(() => {
    const timer = setTimeout(() => setOpen(takeWelcome()))
    return () => clearTimeout(timer)
  }, [])
  useEffect(() => { if (open) dialog.current!.showModal() }, [open])

  if (!open) return null
  const close = () => dialog.current!.close()
  return (
    <dialog
      ref={dialog} className="sheet sheet-wide" aria-labelledby={heading} onClose={() => setOpen(false)}
      onClick={(event) => { if (event.target === dialog.current) close() }}
    >
      <div className="pb-safe">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-line bg-canvas px-5 py-3">
          <h2 id={heading} className="text-2xl font-bold">Bem-vindo! Veja como funciona</h2>
          <button type="button" aria-label="Fechar" className="rounded-control p-3 hover:bg-brand-soft" onClick={close}><Icon name="close" /></button>
        </div>
        <div className="space-y-4 p-5">
          <p>Apresentações de menos de um minuto. Elas ficam sempre em Ajuda e treinamento, no menu.</p>
          <HelpCenter establishmentId={establishmentId} viewer={{ role, hidden_areas: hidden }} welcome />
        </div>
      </div>
    </dialog>
  )
}
