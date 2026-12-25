'use client'
import { useState } from 'react'
import { Toggle } from '@/components/toggle'
import { Field } from '@/components/ui'

/** O prazo só aparece ligado; desligado, o último prazo continua salvo. */
export function AutoApprove({ enabled, minutes }: { enabled: boolean; minutes: number }) {
  const [on, setOn] = useState(enabled)
  return (
    <>
      <Toggle label="Aprovar automaticamente" name="enabled" on={on} onChange={setOn} />
      {on
        ? <Field label="Prazo em minutos" name="minutes" type="number" inputMode="numeric" min={1} max={60} defaultValue={minutes} required />
        : <input type="hidden" name="minutes" value={minutes} />}
    </>
  )
}

/** Desligada é 0%. Ligada, o dono digita a própria porcentagem, sem valor sugerido. */
export function ServiceFee({ percent }: { percent: number }) {
  const [on, setOn] = useState(percent > 0)
  return (
    <>
      <Toggle label="Taxa de serviço" on={on} onChange={setOn} />
      {on
        ? <Field label="Porcentagem da taxa (de 1 a 100)" name="servicePercent" type="number" inputMode="numeric" min={1} max={100} defaultValue={percent || undefined} required />
        : <input type="hidden" name="servicePercent" value={0} />}
    </>
  )
}
