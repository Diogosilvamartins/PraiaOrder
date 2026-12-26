export type Point = { lat: number; lng: number }
/** Última posição do entregador e há quantos segundos ela chegou. */
export type Position = Point & { seconds: number }

const rad = (degrees: number) => (degrees * Math.PI) / 180

/** Distância em metros, em linha reta. A mesma conta de `private.meters`, que decide no banco. */
export function meters(a: Point, b: Point): number {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2
  return Math.round(12_742_000 * Math.asin(Math.min(1, Math.sqrt(h))))
}

/** "350 m" ou "2,4 km". */
export const distanceLabel = (m: number) =>
  m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1).replace('.', ',')} km`

/** Parada há mais tempo que isso, a posição pode já não valer. */
export const STALE_SECONDS = 60

export function agoLabel(seconds: number): string {
  if (seconds < STALE_SECONDS) return 'agora'
  const minutes = Math.floor(seconds / 60)
  return minutes < 60 ? `há ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}` : 'há mais de 1 hora'
}

/** Rota no aplicativo de mapas do aparelho, com o ponto marcado ou, sem ele, o endereço escrito. */
export const routeUrl = (to: Point | null, address: string) =>
  `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(to ? `${to.lat},${to.lng}` : address)}`
