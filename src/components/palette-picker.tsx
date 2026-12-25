'use client'
import { useSyncExternalStore } from 'react'
import { PALETTE_COOKIE, PALETTES, paletteOf, type PaletteName } from '@/features/palette'

const EVENT = 'paleta'
const subscribe = (change: () => void) => {
  window.addEventListener(EVENT, change)
  return () => window.removeEventListener(EVENT, change)
}

function choose(name: PaletteName) {
  document.cookie = `${PALETTE_COOKIE}=${name}; Path=/; Max-Age=31536000; SameSite=Lax`
  document.documentElement.dataset.paleta = name
  window.dispatchEvent(new Event(EVENT))
}

export function PalettePicker() {
  const current = useSyncExternalStore(subscribe, () => paletteOf(document.documentElement.dataset.paleta), () => null)
  return (
    <div role="group" aria-label="Cores da tela" className="flex flex-wrap justify-center gap-2 print:hidden">
      {(Object.keys(PALETTES) as PaletteName[]).map((name) => (
        <button
          key={name} type="button" aria-pressed={current === name} onClick={() => choose(name)}
          className={`flex min-h-12 items-center gap-2 rounded-full border-2 bg-white px-4 text-base font-semibold text-ink ${current === name ? 'border-ink' : 'border-line'}`}
        >
          <span aria-hidden="true" className={`size-4 rounded-full ${PALETTES[name].dot}`} />
          {PALETTES[name].label}
        </button>
      ))}
    </div>
  )
}
