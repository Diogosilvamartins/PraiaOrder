'use client'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Icon } from '@/components/icons'
import { Notice } from '@/components/ui'
import type { CustomerView } from '@/features/customer/session'
import { formatPrice } from '@/features/money'
import { Leave } from './leave'
import { Ordering } from './ordering'

type Screen = 'menu' | 'orders' | 'bill'

/** As três telas do cliente. Todas ficam montadas: trocar de aba não perde um envio no meio. */
export function Screens({ title, spot, top, about, identify, view, closed, due, start, orders, bill, foot }: {
  title: string; spot: string; top: ReactNode; about: ReactNode; identify: ReactNode; view: Pick<CustomerView, 'spotId' | 'sessionId' | 'menu' | 'orders'>
  closed: boolean; due: number; start: Screen; orders: ReactNode; bill: ReactNode; foot: ReactNode
}) {
  const [screen, setScreen] = useState(start)
  const [placed, setPlaced] = useState<number>()
  const [seen, setSeen] = useState<string[]>([])
  const ready = view.orders.filter((o) => o.status === 'ready' && !seen.includes(o.id))
  const readyKey = ready.map((o) => o.id).join()
  useEffect(() => { if (readyKey) navigator.vibrate?.([200, 100, 200]) }, [readyKey])

  const go = (to: Screen) => {
    setScreen(to)
    setPlaced(undefined)
    window.scrollTo({ top: 0 })
  }
  const onPlaced = useCallback((number: number) => {
    setScreen('orders')
    setPlaced(number)
    window.scrollTo({ top: 0 })
  }, [])
  const tab = (value: Screen, icon: 'menu' | 'orders' | 'tabs', label: string) => (
    <button type="button" aria-pressed={screen === value} onClick={() => go(value)} className={`flex min-h-12 items-center justify-center gap-2 rounded-control px-2 font-bold transition active:scale-[0.98] ${screen === value ? 'bg-white text-brand-deep' : 'text-white'}`}>
      <Icon name={icon} className="size-5" />{label}
    </button>
  )
  const shortcut = due > 0 && (
    <div className="fixed inset-x-0 bottom-0 z-20 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <button type="button" onClick={() => go('bill')} className="mx-auto flex min-h-16 w-full max-w-5xl items-center justify-between rounded-2xl bg-brand px-6 font-bold text-white shadow-pop transition active:scale-[0.99]">
        <span className="flex items-center gap-3"><Icon name="tabs" />Fechar conta</span><span>{formatPrice(due)}</span>
      </button>
    </div>
  )

  return (
    <>
      <header className="sticky top-0 z-30 bg-brand-deep text-white shadow-raised">
        <div className="mx-auto max-w-5xl space-y-2 px-4 py-3">
          <div className="flex items-center gap-3">
            <h1 className="min-w-0 flex-1 truncate font-display text-2xl font-bold">{title}</h1>
            <p className="shrink-0 font-semibold text-brand-soft">{spot}</p>
            <Leave spotId={view.spotId} due={due} />
          </div>
          <nav aria-label="Telas" className="grid grid-cols-3 gap-1">
            {tab('menu', 'menu', 'Cardápio')}{tab('orders', 'orders', 'Pedidos')}{tab('bill', 'tabs', 'Conta')}
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-5xl space-y-5 px-4 py-5 pb-32">
        {top}
        {ready.length > 0 && (
          <div role="status" className="flex items-center gap-4 rounded-card border-2 border-good bg-good-soft p-4 text-good">
            <Icon name="bell" className="size-8 shrink-0 motion-safe:animate-bounce" />
            <strong className="min-w-0 flex-1 text-xl">{ready.length === 1 ? `Pedido ${ready[0].number} está pronto!` : `Pedidos ${ready.map((o) => o.number).join(' e ')} estão prontos!`}</strong>
            <button type="button" aria-label="Fechar o aviso" className="rounded-control p-3" onClick={() => setSeen([...seen, ...ready.map((o) => o.id)])}><Icon name="close" /></button>
          </div>
        )}
        <div hidden={screen !== 'menu'} className="space-y-5">
          {about}
          {identify ?? <Ordering spotId={view.spotId} sessionId={view.sessionId} menu={view.menu} closed={closed} onPlaced={onPlaced} idle={shortcut} />}
        </div>
        <div hidden={screen !== 'orders'} className="space-y-5">
          {placed !== undefined && <Notice good message={`Pedido ${placed} recebido.`} />}
          {orders}
          {screen === 'orders' && shortcut}
        </div>
        <div hidden={screen !== 'bill'} className="space-y-5">{bill}</div>
        {foot}
      </main>
    </>
  )
}
