import type { Point } from '@/features/delivery/geo'

/** Localização deste aparelho, uma vez. O navegador pergunta à pessoa. O erro já vem escrito para a tela. */
export function locate(): Promise<Point> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(new Error('Este aparelho não informa a localização.'))
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude }),
      (error) => reject(new Error(error.code === error.PERMISSION_DENIED
        ? 'A localização está bloqueada neste navegador. Libere nas configurações do site.'
        : 'Não deu para achar a sua localização. Tente de novo em um lugar aberto.')),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 30_000 },
    )
  })
}
