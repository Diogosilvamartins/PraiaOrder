'use client'
import { useState } from 'react'
import { AREAS, can, ROLE_LABELS, ROLES, type Area, type HiddenAreas } from '@/auth/permissions'
import { Toggle } from '@/components/toggle'

/** Um interruptor por área que a função pode abrir: ligado aparece no menu dela. Só esconde, nunca dá permissão nova. */
export function Areas({ hidden }: { hidden: HiddenAreas }) {
  const [off, setOff] = useState(() => new Set(Object.entries(hidden).flatMap(([role, areas]) => areas.map((area) => `${role}:${area}`))))
  const set = (key: string, on: boolean) => setOff((before) => {
    const next = new Set(before)
    if (on) next.delete(key)
    else next.add(key)
    return next
  })
  return ROLES.filter((role) => role !== 'owner').map((role) => (
    <fieldset key={role} className="card space-y-2">
      <legend className="sr-only">{ROLE_LABELS[role]}</legend>
      <p aria-hidden="true" className="text-2xl font-bold">{ROLE_LABELS[role]}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {(Object.keys(AREAS) as Area[]).filter((area) => can(role, AREAS[area].action)).map((area) => (
          <Toggle key={area} name={`${role}:${area}`} label={AREAS[area].label} on={!off.has(`${role}:${area}`)} onChange={(on) => set(`${role}:${area}`, on)} />
        ))}
      </div>
    </fieldset>
  ))
}
