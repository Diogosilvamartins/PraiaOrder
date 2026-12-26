'use client'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { Icon } from '@/components/icons'
import { formatPrice } from '@/features/money'
import { EMPTY, saveCart } from './cart'

/** Quem devolve o celular ou troca de mesa sai daqui. */
export function Leave({ spotId, due }: { spotId: string; due: number }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const leave = async () => {
    if (!window.confirm(due > 0
      ? `Sair da mesa? A conta continua aberta: faltam ${formatPrice(due)}.`
      : 'Sair da mesa? Para voltar, leia o QR de novo.')) return
    setBusy(true)
    try {
      const response = await fetch('/mesa/sair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10_000) })
      if (!response.ok) throw new Error(`http ${response.status}`)
      saveCart(spotId, EMPTY)
      router.replace('/mesa?qr=saiu')
    } catch {
      setBusy(false)
      window.alert('Sem resposta. Você ainda está na mesa; toque de novo.')
    }
  }
  return (
    <button type="button" aria-label="Sair da mesa" title="Sair da mesa" disabled={busy} onClick={() => void leave()} className="-my-2 -mr-2 grid size-12 shrink-0 place-items-center rounded-control text-brand-soft active:scale-95 disabled:opacity-60">
      <Icon name="logout" />
    </button>
  )
}
