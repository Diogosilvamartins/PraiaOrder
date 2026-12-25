'use client'
import { useState } from 'react'
import { Toggle } from '@/components/toggle'
import { Button } from '@/components/ui'
import { WEEKDAYS, type DayHours } from '@/features/settings/hours'

const ORDER = [1, 2, 3, 4, 5, 6, 0]
const START = { on: true, opens: '09:00', closes: '18:00' }
const time = 'min-h-12 w-full rounded-control border border-field bg-white px-2'

/** Na primeira vez já vem todos os dias, das 9 às 18: é só ajustar o que for diferente. */
export function Hours({ enabled, saved }: { enabled: boolean; saved: DayHours[] }) {
  const [on, setOn] = useState(enabled)
  const [days, setDays] = useState(() => WEEKDAYS.map((_, weekday) => {
    const day = saved.find((d) => d.weekday === weekday)
    return day ? { on: true, opens: day.opens, closes: day.closes } : { ...START, on: saved.length === 0 }
  }))
  const change = (weekday: number, next: Partial<typeof START>) => setDays(days.map((d, i) => (i === weekday ? { ...d, ...next } : d)))
  const first = ORDER.find((weekday) => days[weekday].on)
  return (
    <>
      <Toggle label="Horário de funcionamento" name="hoursEnabled" on={on} onChange={setOn} />
      {on && (
        <fieldset className="min-w-0 space-y-2">
          <legend className="font-semibold">Fora do horário o cliente vê o cardápio, mas não pede</legend>
          <ul className="divide-y divide-line">
            {ORDER.map((weekday) => {
              const day = days[weekday], name = WEEKDAYS[weekday]
              return (
                <li key={weekday} className="grid items-center gap-x-2 py-2 sm:grid-cols-[7.5rem_1fr]">
                  <label className="flex min-h-12 cursor-pointer items-center gap-3 font-semibold">
                    <input type="checkbox" className="size-7 accent-brand" checked={day.on} onChange={(event) => change(weekday, { on: event.target.checked })} />{name}
                  </label>
                  {day.on ? (
                    <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
                      <input type="time" className={time} aria-label={`${name}, abre`} name={`opens-${weekday}`} value={day.opens} required onChange={(event) => change(weekday, { opens: event.target.value })} />
                      <span>às</span>
                      <input type="time" className={time} aria-label={`${name}, fecha`} name={`closes-${weekday}`} value={day.closes} required onChange={(event) => change(weekday, { closes: event.target.value })} />
                    </div>
                  ) : <span className="text-muted">Fechado</span>}
                </li>
              )
            })}
          </ul>
          {first === undefined ? <p className="font-semibold text-warn">Marque pelo menos um dia.</p> : (
            <Button
              type="button" variant="secondary"
              onClick={(event) => {
                setDays(days.map(() => ({ ...days[first] })))
                event.currentTarget.form?.dispatchEvent(new Event('input', { bubbles: true }))
              }}
            >
              Usar o horário de {WEEKDAYS[first].toLowerCase()} todos os dias
            </Button>
          )}
        </fieldset>
      )}
    </>
  )
}
