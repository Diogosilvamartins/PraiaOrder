'use client'
import { useEffect, useState } from 'react'

const SEND_EVERY_MS = 5_000
export type CourierState = 'asking' | 'on' | 'denied' | 'unavailable' | 'offline'

/**
 * Enquanto `active`, manda a posição deste aparelho a cada poucos segundos e mantém a tela acesa.
 * O navegador para de informar a posição com a tela bloqueada ou em outro aplicativo.
 */
export function useCourier(establishmentId: string, active: boolean): CourierState {
  const [state, setState] = useState<CourierState>('asking')
  useEffect(() => {
    if (!active) return
    if (!('geolocation' in navigator)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- só o navegador sabe se há localização
      setState('unavailable')
      return
    }
    let last: GeolocationCoordinates | null = null
    let busy = false
    let stopped = false
    let lock: WakeLockSentinel | null = null

    const send = async () => {
      if (!last || busy) return
      busy = true
      try {
        const response = await fetch(`/e/${establishmentId}/entregas/posicao`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8_000),
          body: JSON.stringify({ lat: last.latitude, lng: last.longitude, accuracy: last.accuracy }),
        })
        if (response.status === 401) return window.location.reload()
        if (!response.ok) throw new Error(`http ${response.status}`)
        if (!stopped) setState('on')
      } catch {
        if (!stopped) setState('offline')
      } finally { busy = false }
    }
    const watch = navigator.geolocation.watchPosition(
      ({ coords }) => { const first = !last; last = coords; if (first) void send() },
      (error) => {
        if (stopped) return
        // Sem sinal de GPS, a última posição não vale como atual.
        last = null
        setState(error.code === error.PERMISSION_DENIED ? 'denied' : 'unavailable')
      },
      { enableHighAccuracy: true, maximumAge: 5_000 },
    )
    const timer = setInterval(() => void send(), SEND_EVERY_MS)

    // O sistema solta a trava ao sair da tela; pega de novo na volta.
    const awake = async () => {
      if (document.visibilityState !== 'visible' || !('wakeLock' in navigator)) return
      try {
        const got = await navigator.wakeLock.request('screen')
        if (stopped) await got.release()
        else lock = got
      } catch { /* bateria fraca ou sem suporte: a tela pode apagar */ }
    }
    void awake()
    document.addEventListener('visibilitychange', awake)
    return () => {
      stopped = true
      navigator.geolocation.clearWatch(watch)
      clearInterval(timer)
      document.removeEventListener('visibilitychange', awake)
      void lock?.release()
    }
  }, [establishmentId, active])
  return state
}
