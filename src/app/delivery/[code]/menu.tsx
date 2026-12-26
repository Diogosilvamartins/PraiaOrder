'use client'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { CartBar, Catalog, type Product } from '@/app/mesa/catalog'
import { unitCents } from '@/app/mesa/cart-lines'
import { addLine, EMPTY, loadCart, removeOne, saveCart, withoutDrinkNotes, type Cart, type Line } from '@/app/mesa/cart'
import { Offline } from '@/app/mesa/online'
import { AboutCard } from '@/components/about-card'
import { Contact } from '@/components/contact'
import { EventsStrip } from '@/components/events-strip'
import { Icon } from '@/components/icons'
import { Notice } from '@/components/ui'
import { STAGES, stageOf, type DeliveryView } from '@/features/delivery/types'
import { formatPrice } from '@/features/money'
import { openingLabel } from '@/features/settings/hours'
import { Checkout } from './checkout'

export function Menu({ code, view }: { code: string; view: DeliveryView }) {
  const { about, menu, orders } = view
  const cartKey = `delivery:${code}`
  const [cart, setCart] = useState<Cart>(EMPTY)
  const [loaded, setLoaded] = useState(false)
  const [open, setOpen] = useState(false)
  const [full, setFull] = useState(false)
  const closed = !view.enabled || !view.open
  const products = new Map(menu.flatMap((c) => c.products).map((p) => [p.id, p]))

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- roda uma vez; no servidor não há carrinho */
    setCart(loadCart(cartKey))
    setLoaded(true)
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [cartKey])

  const update = useCallback((next: Cart) => { setCart(next); saveCart(cartKey, next) }, [cartKey])
  /** Mudar o carrinho vira um pedido novo, com chave nova. Com um envio sem resposta, ele fica travado. */
  const edit = (lines: Line[], note = cart.note) => {
    const drinks = lines.some((l) => products.get(l.productId)?.station === 'bar')
    update({ lines, note: drinks ? note : withoutDrinkNotes(note), sendKey: null, sentBy: null })
  }
  const locked = cart.sendKey !== null

  const subtotal = cart.lines.reduce((t, line) => t + unitCents(products, line) * line.quantity, 0)
  const count = cart.lines.reduce((t, line) => t + line.quantity, 0)
  const running = orders.filter((o) => o.delivery === 'waiting' || o.delivery === 'out')

  const add = (product: Product, adding: Pick<Line, 'optionIds' | 'doneness'>) => {
    navigator.vibrate?.(30)
    const lines = addLine(cart.lines, { productId: product.id, ...adding })
    setFull(!lines)
    if (lines) edit(lines)
  }

  return (
    <>
      <header className="sticky top-0 z-30 bg-brand-deep text-white shadow-raised">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3">
          <div className="min-w-0">
            <h1 className="truncate font-display text-2xl font-bold">{about.name}</h1>
            <p className="text-base text-brand-soft">Cardápio digital{view.enabled && ', entrega'}</p>
          </div>
          {(view.enabled || locked) && (
            <button type="button" aria-label={`Abrir o carrinho, ${count} ${count === 1 ? 'item' : 'itens'}`} onClick={() => setOpen(true)} className="relative grid size-13 shrink-0 place-items-center rounded-full bg-price transition active:scale-95">
              <Icon name="cart" />
              {count > 0 && <span aria-hidden="true" className="absolute -top-1 -right-1 grid h-6 min-w-6 place-items-center rounded-full bg-white px-1 text-sm font-bold text-ink">{count}</span>}
            </button>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-5xl space-y-5 px-4 py-6 pb-32">
        <Offline />
        {running.map((order) => (
          <Link key={order.id} href={`/delivery/${code}/${order.id}`} className="card card-link flex items-center gap-4 border-2 border-good! p-4!">
            <span className="rounded-full bg-good p-3 text-white"><Icon name={STAGES[stageOf(order)].icon} /></span>
            <span className="min-w-0 flex-1"><strong className="block">Acompanhar o pedido {order.number}</strong>{STAGES[stageOf(order)].label}</span>
            <Icon name="forward" />
          </Link>
        ))}
        {!view.enabled ? <Notice message="Este cardápio é só para consulta. Para pedir, leia o QR da sua mesa." />
          : !view.open && <Notice message={`Fechado para pedidos agora.${view.opens ? ` Abre ${openingLabel(view.opens)}.` : ''}`} />}

        <AboutCard about={about} />
        <EventsStrip events={about.events} />
        {view.enabled && (
          <p className="flex flex-wrap gap-x-5 gap-y-1 font-semibold">
            <span className="flex items-center gap-2"><Icon name="delivery" className="size-5" />{view.feeCents ? `Entrega ${formatPrice(view.feeCents)}` : 'Entrega grátis'}</span>
            {about.prepMinutes > 0 && <span className="flex items-center gap-2"><Icon name="clock" className="size-5" />Preparo de uns {about.prepMinutes} minutos</span>}
          </p>
        )}

        {full && <Notice message="O carrinho está cheio. Envie este pedido e faça outro." />}
        {locked && <Notice message="Falta terminar o envio do seu pedido. Abra o carrinho e toque em Tentar de novo." />}
        <Catalog menu={menu} lines={cart.lines} disabled={!loaded || locked || closed} add={view.enabled ? add : undefined} remove={(product) => edit(removeOne(cart.lines, product.id))} />
        <Contact about={about} />
      </main>
      {(view.enabled || locked) && count > 0 && !open && <CartBar count={count} cents={subtotal} onClick={() => setOpen(true)} />}
      {open && <Checkout code={code} view={view} cart={cart} update={update} edit={edit} products={products} subtotal={subtotal} closed={closed} close={() => setOpen(false)} />}
    </>
  )
}
