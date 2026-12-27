'use client'
import { useEffect, useState } from 'react'

type State = 'loading' | 'unsupported' | 'install' | 'off' | 'on' | 'denied' | 'failed' | 'busy'

const toBytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

/** Liga o aviso com o celular bloqueado neste aparelho, com um toque. */
export function PushToggle({ establishmentId }: { establishmentId: string }) {
  const [state, setState] = useState<State>('loading')
  const url = `/e/${establishmentId}/avisos`
  const headers = { 'Content-Type': 'application/json' }

  useEffect(() => {
    const check = async () => {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        // No iPhone o aviso só existe depois de colocar o site na tela de início.
        return setState(/iPhone|iPad/.test(navigator.userAgent) ? 'install' : 'unsupported')
      }
      if (Notification.permission === 'denied') return setState('denied')
      const current = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()
      if (!current) return setState('off')
      // Reenvia a inscrição: o aparelho pode ter trocado de pessoa ou de estabelecimento.
      await fetch(`/e/${establishmentId}/avisos`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(current.toJSON()) })
      setState('on')
    }
    check().catch(() => setState('failed'))
  }, [establishmentId])

  const turnOn = async () => {
    setState('busy')
    try {
      if (await Notification.requestPermission() !== 'granted') return setState('denied')
      await navigator.serviceWorker.register('/sw.js')
      const registration = await navigator.serviceWorker.ready
      const { key } = (await (await fetch(url, { signal: AbortSignal.timeout(10_000) })).json()) as { key: string }
      const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(key) })
      const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(subscription.toJSON()), signal: AbortSignal.timeout(10_000) })
      if (((await response.json()) as { result: string }).result !== 'ok') throw new Error('recusado')
      setState('on')
    } catch {
      setState('failed')
    }
  }

  const turnOff = async () => {
    setState('busy')
    try {
      const current = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()
      if (current) {
        await fetch(url, { method: 'DELETE', headers, body: JSON.stringify({ endpoint: current.endpoint }) })
        await current.unsubscribe()
      }
      setState('off')
    } catch {
      setState('failed')
    }
  }

  if (state === 'loading' || state === 'unsupported') return null
  if (state === 'install') return <p className="text-base text-muted">Para ser avisado com o iPhone bloqueado, toque em Compartilhar e em “Adicionar à Tela de Início”.</p>
  if (state === 'denied') return <p className="text-base text-warn">As notificações estão bloqueadas. Libere nos ajustes do navegador.</p>
  return (
    <button type="button" disabled={state === 'busy'} onClick={() => void (state === 'on' ? turnOff() : turnOn())}
      className="min-h-12 rounded-card border px-4 text-base font-semibold">
      {state === 'on' ? 'Aviso no celular ligado. Desligar' : state === 'busy' ? 'Aguarde…' : state === 'failed' ? 'Não deu certo. Tocar de novo' : 'Avisar com o celular bloqueado'}
    </button>
  )
}
