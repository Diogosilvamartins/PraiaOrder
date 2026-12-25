import { useSyncExternalStore } from 'react'

const KEY = 'praia-cliente'
type Identity = { name?: string; whatsapp?: string }

// Navegação privada pode bloquear o armazenamento: aí só não vem preenchido.
const read = () => { try { return localStorage.getItem(KEY) ?? '' } catch { return '' } }
function parse(saved: string): Identity {
  try { return JSON.parse(saved || '{}') } catch { return {} }
}
function save(identity: Identity) {
  try { localStorage.setItem(KEY, JSON.stringify(identity)) } catch { /* sem armazenamento, digita de novo na próxima */ }
}

/** Nome e WhatsApp digitados antes neste aparelho, na mesa ou na fila. `saved` serve de `key` do formulário. */
export function useSavedIdentity() {
  const saved = useSyncExternalStore(() => () => {}, read, () => '')
  return { saved, ...parse(saved), save }
}
