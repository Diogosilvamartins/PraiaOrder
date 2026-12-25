/** Tempo do treinamento: cada cena dura 6 segundos, uma depois da outra. */
export const SCENE_MS = 6000

export const durationMs = (scenes: number) => scenes * SCENE_MS

/** Cena que está na tela em um instante do módulo. A última continua na tela no fim. */
export const sceneAt = (ms: number, scenes: number) => Math.min(scenes - 1, Math.max(0, Math.floor(ms / SCENE_MS)))

/** Relógio de player: 0:06, 1:12. */
export function clock(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 1000)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
