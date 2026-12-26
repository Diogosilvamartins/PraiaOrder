'use client'
import { Button, type Variant } from './ui'
import { useAct } from './use-act'

export function ActionButton({ establishmentId, body, confirm, variant, label, children }: {
  establishmentId: string; body: Record<string, string | boolean | null>; confirm?: string; variant?: Variant; label?: string; children: string
}) {
  const { send, sending, busy, error } = useAct(establishmentId)
  return (
    <div className="space-y-1">
      <Button type="button" variant={variant} aria-label={label} disabled={busy} onClick={() => void send(body, confirm)}>
        {sending ? 'Enviando…' : children}
      </Button>
      {error && <p role="alert" className="text-base font-semibold text-price">{error}</p>}
    </div>
  )
}
