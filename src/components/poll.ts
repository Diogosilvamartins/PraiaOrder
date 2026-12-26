import { useEffect, useRef, useState } from 'react'

const EVERY_MS = 3_000

/**
 * Consulta `url` de tempos em tempos e ao voltar para a tela. Cada resposta vai para `onData`.
 * Devolve se a última tentativa falhou. Uma consulta por vez, com prazo, para a internet ruim
 * não empilhar pedidos.
 */
export function usePoll<T>(url: string, onData: (data: T) => void, everyMs = EVERY_MS) {
  const [offline, setOffline] = useState(false)
  const latest = useRef(onData)
  useEffect(() => { latest.current = onData })
  useEffect(() => {
    let busy = false
    let stopped = false
    const run = async () => {
      if (busy) return
      busy = true
      try {
        const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
        // Sessão que acabou: a tela de login é a resposta certa.
        if (response.status === 401) return window.location.reload()
        if (!response.ok) throw new Error(`http ${response.status}`)
        const data = (await response.json()) as T
        if (!stopped) {
          setOffline(false)
          latest.current(data)
        }
      } catch {
        if (!stopped) setOffline(true)
      } finally {
        busy = false
      }
    }
    void run()
    const timer = setInterval(run, everyMs)
    window.addEventListener('online', run)
    document.addEventListener('visibilitychange', run)
    return () => {
      stopped = true
      clearInterval(timer)
      window.removeEventListener('online', run)
      document.removeEventListener('visibilitychange', run)
    }
  }, [url, everyMs])
  return offline
}
