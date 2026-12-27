'use client'
import { useEffect } from 'react'

/** Liga o guardião de internet ruim e entrega a ele o que esta tela já carregou. */
export function OfflineWorker() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    const start = async () => {
      await navigator.serviceWorker.register('/sw.js')
      const { active } = await navigator.serviceWorker.ready
      const loaded = performance.getEntriesByType('resource').map((entry) => entry.name)
        .filter((name) => name.includes('/_next/static/') || name.includes('/imagem/'))
      active?.postMessage({ keep: [location.pathname, ...loaded] })
    }
    // Sem o guardião a tela funciona igual; só não abre sem sinal.
    start().catch(() => {})
  }, [])
  return null
}
