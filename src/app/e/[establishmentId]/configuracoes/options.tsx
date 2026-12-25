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

const PERCENTS = [5, 8, 10, 12, 15]

/** Desligada é 0%. Ao ligar, já vem 10%, o mais comum. */
export function ServiceFee({ percent }: { percent: number }) {
  const [on, setOn] = useState(percent > 0)
  const start = percent || 10
  return (
    <>
      <Toggle label="Taxa de serviço" on={on} onChange={setOn} />
      {on ? (
        <fieldset>
          <legend className="font-semibold">Quanto cobrar (o cliente pode pedir para tirar)</legend>
          <div className="mt-1.5 grid grid-cols-5 gap-2">
            {[...new Set([...PERCENTS, start])].sort((a, b) => a - b).map((p) => (
              <label key={p} className="flex min-h-12 cursor-pointer items-center justify-center rounded-control border border-field bg-white text-base font-bold transition active:scale-95 has-checked:border-brand has-checked:bg-brand has-checked:text-white has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand-deep">
                <input type="radio" name="servicePercent" value={p} defaultChecked={p === start} className="sr-only" />{p}%
              </label>
            ))}
          </div>
        </fieldset>
      ) : <input type="hidden" name="servicePercent" value={0} />}
    </>
  )
}
