import { useSyncExternalStore } from 'react'

// Fica neste aparelho: é só uma preferência de tela, não vale uma coluna no banco.
const OFF = 'praia-ajuda-desligada'
const SEEN = 'praia-ajuda-vista'
const listeners = new Set<() => void>()

/** O navegador pode bloquear o armazenamento; aí a ajuda só não abre sozinha. */
function attempt<T>(run: () => T, fallback: T): T {
  try { return run() } catch { return fallback }
}
const isOff = () => attempt(() => localStorage.getItem(OFF) !== null, true)

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function setHelpOff(off: boolean) {
  attempt(() => (off ? localStorage.setItem(OFF, '1') : localStorage.removeItem(OFF)), undefined)
  listeners.forEach((listener) => listener())
}

export const useHelpOff = () => useSyncExternalStore(subscribe, isOff, () => false)

/** Verdadeiro uma vez por visita, e só para quem não desligou. */
export function takeWelcome(): boolean {
  return attempt(() => {
    if (isOff() || sessionStorage.getItem(SEEN)) return false
    sessionStorage.setItem(SEEN, '1')
    return true
  }, false)
}
