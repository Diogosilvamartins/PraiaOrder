'use client'
import { useFormStatus } from 'react-dom'
import { SwitchTrack } from '@/components/switch-track'

/** Muda na hora do toque; se o servidor recusar, volta ao valor salvo. */
export function Switch({ label, on, words }: { label: string; on: boolean; words: [on: string, off: string] }) {
  const { pending } = useFormStatus()
  const shown = pending ? !on : on
  return (
    <button role="switch" aria-checked={shown} aria-label={label} disabled={pending} className="flex min-h-12 items-center gap-3 font-semibold">
      <SwitchTrack on={shown} />
      {words[shown ? 0 : 1]}
    </button>
  )
}
