'use client'
import { useFormStatus } from 'react-dom'

/** Muda na hora do toque; se o servidor recusar, volta ao valor salvo. */
export function Switch({ label, on, words }: { label: string; on: boolean; words: [on: string, off: string] }) {
  const { pending } = useFormStatus()
  const shown = pending ? !on : on
  return (
    <button role="switch" aria-checked={shown} aria-label={label} disabled={pending} className="flex min-h-12 items-center gap-3 font-semibold">
      <span aria-hidden="true" className={`flex h-8 w-14 items-center rounded-full px-1 transition-colors ${shown ? 'bg-brand' : 'bg-field'}`}>
        <span className={`size-6 rounded-full bg-white shadow-card transition-transform ${shown ? 'translate-x-6' : ''}`} />
      </span>
      {words[shown ? 0 : 1]}
    </button>
  )
}
