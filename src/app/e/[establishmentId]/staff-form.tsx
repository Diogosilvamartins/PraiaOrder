'use client'
import type { ReactNode } from 'react'

/** Formulário da equipe: leva o estabelecimento e a intenção em campos ocultos. `confirm` pergunta antes. */
export function StaffForm({ action, establishmentId, intent, id, confirm, className = 'space-y-3', children }: {
  action: (form: FormData) => Promise<void>; establishmentId: string; intent: string; id?: string; confirm?: string
  className?: string; children: ReactNode
}) {
  return (
    <form action={action} className={className} onSubmit={(event) => { if (confirm && !window.confirm(confirm)) event.preventDefault() }}>
      <input type="hidden" name="establishmentId" value={establishmentId} />
      <input type="hidden" name="intent" value={intent} />
      {id && <input type="hidden" name="id" value={id} />}
      {children}
    </form>
  )
}
