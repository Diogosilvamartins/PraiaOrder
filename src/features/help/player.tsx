'use client'
import { useEffect, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui'
import { clock, durationMs, SCENE_MS, sceneAt } from './clock'
import type { HelpModule } from './modules'

const TICK_MS = 100

/** Cenas animadas com narração em texto. Sem vídeo: pesa quase nada e funciona com pouco sinal. */
export function Player({ module }: { module: HelpModule }) {
  const count = module.scenes.length
  const total = durationMs(count)
  const [ms, setMs] = useState(0)
  const [playing, setPlaying] = useState(true)
  const ended = ms >= total
  const running = playing && !ended

  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setMs((now) => Math.min(total, now + TICK_MS)), TICK_MS)
    return () => clearInterval(timer)
  }, [running, total])

  const index = sceneAt(ms, count)
  const scene = module.scenes[index]
  const restart = () => { setMs(0); setPlaying(true) }

  return (
    <section aria-label={module.title} className="card overflow-hidden p-0!">
      {/* A chave refaz a animação a cada cena. O desenho repete o que o texto já diz. */}
      <div aria-hidden="true" className={`flex min-h-80 items-center justify-center bg-linear-to-br from-brand-soft to-canvas p-4 ${running ? '' : 'scene-paused'}`}>
        <div key={index} className="flex w-full justify-center">{scene.visual}</div>
      </div>
      <div className="space-y-4 p-5">
        <div aria-live="polite" className="min-h-40 sm:min-h-28">
          <p className="text-base font-semibold text-brand">Cena {index + 1} de {count}</p>
          <h2 className="text-2xl font-bold">{scene.title}</h2>
          <p>{scene.text}</p>
        </div>
        <input
          type="range" className="h-8 w-full accent-brand" aria-label="Progresso" aria-valuetext={`Cena ${index + 1} de ${count}`}
          min={0} max={total} step={TICK_MS} value={ms} onChange={(event) => setMs(Number(event.target.value))}
        />
        <div className="grid grid-cols-3 gap-2">
          <Button type="button" variant="secondary" aria-label="Cena anterior" disabled={index === 0} onClick={() => setMs((index - 1) * SCENE_MS)}><Icon name="back" /></Button>
          <Button type="button" aria-label={ended ? 'Ver de novo' : playing ? 'Pausar' : 'Continuar'} onClick={() => (ended ? restart() : setPlaying(!playing))}>
            <Icon name={ended ? 'restart' : playing ? 'pause' : 'play'} />
          </Button>
          <Button type="button" variant="secondary" aria-label="Próxima cena" disabled={index === count - 1} onClick={() => setMs((index + 1) * SCENE_MS)}><Icon name="forward" /></Button>
        </div>
        <p className="text-center text-base text-muted tabular-nums">{clock(ms)} / {clock(total)}</p>
      </div>
    </section>
  )
}
