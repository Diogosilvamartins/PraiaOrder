'use client'
import 'leaflet/dist/leaflet.css'
import type { Map as LeafletMap, Marker } from 'leaflet'
import { useEffect, useRef, useState } from 'react'
import type { Point } from '@/features/delivery/geo'
import { TILE_CREDIT, TILE_URL } from '@/features/delivery/tiles'
import { PATHS } from './icons'

export type Pin = Point & { id: string; kind: 'store' | 'home' | 'courier'; label: string; /** Posição antiga: aparece apagada. */ stale?: boolean }
const LOOK = { store: 'place', home: 'pin', courier: 'delivery' } as const
const SVG = 'http://www.w3.org/2000/svg'

/** O nome entra como texto, nunca como HTML: ele vem de quem digitou. */
function face({ kind, label, stale }: Pin) {
  const box = document.createElement('div')
  box.className = `map-pin map-pin-${kind}${stale ? ' map-pin-stale' : ''}`
  box.title = label
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(SVG, 'path')
  path.setAttribute('d', PATHS[LOOK[kind]])
  svg.append(path)
  box.append(svg)
  if (kind === 'courier') {
    const name = document.createElement('span')
    name.textContent = label
    box.append(name)
  }
  return box
}

/**
 * Mapa com os pontos sempre à vista, até a pessoa mexer nele. Com `onPick`, tocar no mapa ou arrastar
 * o pino `home` escolhe o ponto.
 */
export function PlaceMap({ pins, label, center, onPick, className = 'h-72' }: {
  pins: Pin[]; label: string; center?: Point; onPick?: (point: Point) => void; className?: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const map = useRef<LeafletMap | null>(null)
  const markers = useRef(new Map<string, Marker>())
  const touched = useRef(false)
  const pick = useRef(onPick)
  const [leaflet, setLeaflet] = useState<typeof import('leaflet') | null>(null)
  const [moved, setMoved] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => { pick.current = onPick })

  useEffect(() => {
    let gone = false
    const known = markers.current
    // O Leaflet só existe no navegador e só é baixado por quem abre um mapa.
    import('leaflet').then((module) => {
      if (gone || !box.current) return
      const L = module.default
      const created = L.map(box.current, { scrollWheelZoom: false, zoomControl: true, attributionControl: true })
      created.attributionControl.setPrefix(false)
      L.tileLayer(TILE_URL, { maxZoom: 19, attribution: TILE_CREDIT }).addTo(created)
      created.on('click', (event) => pick.current?.({ lat: event.latlng.lat, lng: event.latlng.lng }))
      created.on('dragstart', () => { touched.current = true; setMoved(true) })
      map.current = created
      setLeaflet(L)
    }).catch(() => setFailed(true))
    return () => {
      gone = true
      map.current?.remove()
      map.current = null
      known.clear()
    }
  }, [])

  const picking = !!onPick
  const shape = JSON.stringify([pins, center])
  useEffect(() => {
    const L = leaflet, current = map.current
    if (!L || !current) return
    const [list, middle] = JSON.parse(shape) as [Pin[], Point | null]
    for (const [id, marker] of markers.current) {
      if (!list.some((pin) => pin.id === id)) { marker.remove(); markers.current.delete(id) }
    }
    for (const pin of list) {
      const icon = L.divIcon({ html: face(pin), className: '', iconSize: [44, 44], iconAnchor: [22, 22] })
      const known = markers.current.get(pin.id)
      if (known) { known.setLatLng(pin).setIcon(icon); continue }
      const marker = L.marker(pin, { icon, alt: pin.label, keyboard: false, draggable: picking && pin.kind === 'home', zIndexOffset: pin.kind === 'courier' ? 1000 : 0 }).addTo(current)
      marker.on('dragend', () => { const at = marker.getLatLng(); pick.current?.({ lat: at.lat, lng: at.lng }) })
      markers.current.set(pin.id, marker)
    }
    if (touched.current && !moved) touched.current = false
    if (touched.current) return
    if (list.length > 1) current.fitBounds(L.latLngBounds(list), { padding: [48, 48], maxZoom: 17 })
    else if (list[0] ?? middle) current.setView(list[0] ?? middle!, 17)
  }, [leaflet, shape, picking, moved])

  if (failed) return <p className="rounded-control bg-warn-soft p-4 font-semibold text-warn">Não deu para abrir o mapa. Recarregue a página.</p>
  return (
    <div role="region" aria-label={label} className={`relative isolate overflow-hidden rounded-card border border-line bg-line/40 ${className}`}>
      <div ref={box} className="size-full" />
      {moved && (
        <button type="button" onClick={() => setMoved(false)} className="absolute top-2 right-2 z-[1001] min-h-12 rounded-full bg-white px-4 text-base font-bold shadow-raised">Centralizar</button>
      )}
    </div>
  )
}
