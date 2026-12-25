'use client'
import { useState } from 'react'
import { Button } from './ui'

/** Quantas pessoas, sem teclado: dois botões grandes. */
export function Party() {
  const [n, setN] = useState(2)
  const change = (next: number) => setN(Math.min(50, Math.max(1, next)))
  return (
    <fieldset>
      <legend className="font-semibold">Quantas pessoas?</legend>
      <input type="hidden" name="party" value={n} />
      <div className="mt-1.5 flex items-center gap-4">
        <Button type="button" variant="secondary" className="w-16! text-2xl" aria-label="Menos uma pessoa" disabled={n === 1} onClick={() => change(n - 1)}>-</Button>
        <output aria-live="polite" aria-label="Pessoas" className="min-w-10 text-center font-display text-4xl font-bold">{n}</output>
        <Button type="button" variant="secondary" className="w-16! text-2xl" aria-label="Mais uma pessoa" onClick={() => change(n + 1)}>+</Button>
      </div>
    </fieldset>
  )
}
