import { useCallback, useEffect, useRef, useState } from 'react'

/** Três bipes. */
function beep(audio: AudioContext) {
  for (const at of [0, 0.25, 0.5]) {
    const tone = audio.createOscillator()
    const volume = audio.createGain()
    tone.frequency.value = 880
    volume.gain.setValueAtTime(0.6, audio.currentTime + at)
    volume.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + at + 0.2)
    tone.connect(volume).connect(audio.destination)
    tone.start(audio.currentTime + at)
    tone.stop(audio.currentTime + at + 0.2)
  }
}

/** Som e vibração de aviso. O navegador só deixa tocar depois do primeiro toque da pessoa, em qualquer lugar da tela. */
export function useSound() {
  const audio = useRef<AudioContext | null>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const enable = () => {
      if (audio.current) return
      audio.current = new AudioContext()
      setReady(true)
    }
    window.addEventListener('pointerdown', enable, { once: true })
    window.addEventListener('keydown', enable, { once: true })
    return () => { window.removeEventListener('pointerdown', enable); window.removeEventListener('keydown', enable) }
  }, [])
  const play = useCallback(() => {
    if (audio.current) beep(audio.current)
    navigator.vibrate?.([200, 100, 200])
  }, [])
  return { ready, play }
}
