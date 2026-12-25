'use client'
import { useState } from 'react'
import { Icon } from '@/components/icons'
import { Field } from '@/components/ui'

/** Botão de ligar e desligar. O prazo só aparece ligado; desligado, o último prazo continua salvo. */
export function AutoApprove({ enabled, minutes }: { enabled: boolean; minutes: number }) {
  const [on, setOn] = useState(enabled)
  return (
    <>
      <label className={`flex min-h-14 cursor-pointer items-center gap-2 rounded-control border px-3 py-2 text-base transition active:scale-[0.99] has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand-deep ${on ? 'border-brand bg-brand-soft' : 'border-field bg-white'}`}>
        <input type="checkbox" role="switch" name="enabled" className="sr-only" checked={on} onChange={(event) => setOn(event.target.checked)} />
        <Icon name={on ? 'check' : 'close'} className="size-5 text-brand" />
        <span>Aprovar automaticamente</span>
        <strong aria-hidden="true" className="ml-auto">{on ? 'Ligado' : 'Desligado'}</strong>
      </label>
      {on
        ? <Field label="Prazo em minutos" name="minutes" type="number" inputMode="numeric" min={1} max={60} defaultValue={minutes} required />
        : <input type="hidden" name="minutes" value={minutes} />}
    </>
  )
}
