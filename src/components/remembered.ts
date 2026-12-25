import { useCallback, useState } from 'react'

// Só o navegador grava aqui; no servidor o mapa fica sempre vazio.
const memory = new Map<string, unknown>()

/**
 * `useState` que sobrevive à remontagem da página. O Next recria a página quando a busca do endereço
 * muda, e toda ação da equipe volta com `?m=`: sem isto a gaveta fecharia e o filtro se perderia.
 */
export function useRemembered<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => (memory.has(key) ? (memory.get(key) as T) : initial))
  const set = useCallback((next: T) => {
    memory.set(key, next)
    setValue(next)
  }, [key])
  return [value, set] as const
}
