'use client'
import { useEffect, useRef, useState } from 'react'

const SEGMENTS = 12
const point = (i: number) => {
  const angle = (i / SEGMENTS) * Math.PI * 2
  return `${(50 + 50 * Math.cos(angle)).toFixed(2)} ${(50 + 50 * Math.sin(angle)).toFixed(2)}`
}

/**
 * A praia vista de cima. O guarda-sol parado aparece na hora; o 3D é carregado depois e toma o lugar dele.
 * Fica parado para quem pede menos movimento, economiza dados ou não tem WebGL.
 */
export function Beach() {
  const area = useRef<HTMLDivElement>(null)
  const slot = useRef<HTMLDivElement>(null)
  const [live, setLive] = useState(false)

  useEffect(() => {
    const saveData = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData
    if (saveData || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    if (!document.createElement('canvas').getContext('webgl2')) return

    // Criado aqui, e não no JSX: um canvas já descartado não aceita outro contexto WebGL.
    const canvas = document.createElement('canvas')
    canvas.className = 'absolute -inset-[15%] h-[130%] w-[130%]'
    let dispose: (() => void) | undefined
    let cancelled = false
    import('./umbrella-scene')
      .then(({ mountUmbrella }) => {
        if (cancelled) return
        slot.current!.append(canvas)
        dispose = mountUmbrella(canvas, area.current!)
        setLive(true)
      })
      // Sem o 3D a tela continua completa, com o guarda-sol parado.
      .catch(() => canvas.remove())
    return () => {
      cancelled = true
      dispose?.()
      canvas.remove()
    }
  }, [])

  return (
    <div ref={area} aria-hidden="true" className="absolute inset-0 overflow-hidden bg-[#f0d394] [container-type:size]">
      <svg className="absolute inset-x-0 top-0 h-2/5 w-full" viewBox="0 0 100 40" preserveAspectRatio="none">
        <path d="M0 0H100V22C70 38 35 8 0 26Z" fill="#00606b" />
        <path d="M0 26C35 8 70 38 100 22" fill="none" stroke="#fff" strokeWidth="8" vectorEffect="non-scaling-stroke" />
      </svg>
      <div ref={slot} className="absolute left-[68%] top-[56%] size-[min(80cqh,64cqw)] -translate-x-1/2 -translate-y-1/2">
        {!live && (
          <svg data-testid="guarda-sol-fixo" className="absolute inset-0 size-full overflow-visible" viewBox="0 0 100 100">
            <circle cx="61" cy="62" r="50" fill="#7a5a1e" opacity="0.35" />
            {Array.from({ length: SEGMENTS }, (_, i) => (
              <path key={i} d={`M50 50L${point(i)}L${point(i + 1)}Z`} fill={i % 2 ? '#fff' : '#c8102e'} />
            ))}
            <circle cx="50" cy="50" r="4" fill="#000" />
          </svg>
        )}
      </div>
    </div>
  )
}
