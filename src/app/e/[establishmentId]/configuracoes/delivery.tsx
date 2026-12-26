'use client'
import { useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { locate } from '@/components/locate'
import { PlaceMap } from '@/components/map'
import { Toggle } from '@/components/toggle'
import { Button, Field, Notice } from '@/components/ui'
import type { Point } from '@/features/delivery/geo'
import { inputPrice, PRICE_INPUT } from '@/features/money'

/** Meio do litoral da Bahia, só para o mapa abrir em algum lugar antes de a pessoa escolher. */
const BAHIA: Point = { lat: -14.277, lng: -38.996 }

/** Desligado, o que já foi preenchido continua salvo. */
export function DeliveryOptions({ enabled, feeCents, radius, point: saved }: { enabled: boolean; feeCents: number; radius: number | null; point: Point | null }) {
  const [on, setOn] = useState(enabled)
  const [limited, setLimited] = useState(radius !== null)
  const [point, setPoint] = useState(saved)
  const [picking, setPicking] = useState(saved !== null)
  const [finding, setFinding] = useState(false)
  const [error, setError] = useState('')
  const hidden = useRef<HTMLInputElement>(null)

  const choose = (next: Point) => {
    setPoint(next)
    // Mudar pelo mapa também conta como alteração não salva.
    hidden.current!.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const here = async () => {
    setFinding(true)
    setError('')
    try { choose(await locate()) } catch (e) { setError((e as Error).message) } finally { setFinding(false); setPicking(true) }
  }

  return (
    <>
      <Toggle label="Fazer entregas" name="enabled" on={on} onChange={setOn} />
      <input ref={hidden} type="hidden" name="point" value={point ? `${point.lat},${point.lng}` : ''} />
      <div hidden={!on} className="space-y-4">
        <Field label="Taxa de entrega (0 para grátis)" name="fee" defaultValue={inputPrice(feeCents)} {...PRICE_INPUT} required />
        <div className="space-y-3">
          <p className="font-semibold">Onde fica o estabelecimento</p>
          <p className="text-base text-muted">Aparece no mapa do cliente e serve para medir a distância da entrega.</p>
          <Button type="button" variant="secondary" disabled={finding} onClick={() => void here()}><Icon name="locate" className="size-5" />{finding ? 'Procurando…' : 'Estou nele agora: usar minha localização'}</Button>
          <Notice message={error ? `${error} Ou toque no lugar certo no mapa.` : undefined} />
          {picking && (
            <>
              <PlaceMap label="Onde fica o estabelecimento" pins={point ? [{ ...point, id: 'home', kind: 'home', label: 'Estabelecimento' }] : []} center={BAHIA} onPick={choose} />
              <p className="text-base text-muted">Toque no mapa para acertar o ponto.</p>
            </>
          )}
          {!picking && <button type="button" className="min-h-12 font-bold text-brand underline" onClick={() => setPicking(true)}>Escolher no mapa</button>}
        </div>
        {point && (
          <>
            <Toggle label="Limitar a distância" name="limited" on={limited} onChange={setLimited} />
            {limited && <Field label="Entregar até quantos quilômetros" name="radius" type="number" inputMode="decimal" step="0.1" min={0.1} max={100} defaultValue={radius ? radius / 1000 : undefined} required={on} />}
            {limited && <p className="text-base text-muted">Em linha reta, e só para quem marca o ponto no mapa. Endereço digitado não é medido: confira antes de aceitar.</p>}
          </>
        )}
      </div>
    </>
  )
}
