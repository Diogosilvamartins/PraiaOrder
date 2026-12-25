'use client'
import { useSyncExternalStore } from 'react'
import { Notice } from '@/components/ui'

function subscribe(change: () => void) {
  window.addEventListener('online', change)
  window.addEventListener('offline', change)
  return () => { window.removeEventListener('online', change); window.removeEventListener('offline', change) }
}

export function Offline() {
  const online = useSyncExternalStore(subscribe, () => navigator.onLine, () => true)
  return online ? null : <Notice message="Sem internet. O carrinho continua salvo neste aparelho." />
}
