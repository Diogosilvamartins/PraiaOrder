'use client'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { addLine, EMPTY, loadCart, removeOne, saveCart, withoutDrinkNotes, type Cart, type Line } from '@/app/mesa/cart'
import { Offline } from '@/app/mesa/online'
import { CategoryName } from '@/components/category-name'
import { Contact } from '@/components/contact'
import { Icon } from '@/components/icons'
import { Notice } from '@/components/ui'
import { STAGES, stageOf, type DeliveryView } from '@/features/delivery/types'
import { formatPrice } from '@/features/money'
import { DEFAULT_DONENESS } from '@/features/orders/doneness'
import { openingLabel } from '@/features/settings/hours'
import { Checkout } from './checkout'

/* eslint-disable @next/next/no-img-element -- já vêm no tamanho certo e com cache definitivo */

type Product = DeliveryView['menu'][number]['products'][number]
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export function Menu({ code, view }: { code: string; view: DeliveryView }) {
  const { about, menu, orders } = view
  const cartKey = `delivery:${code}`
  const [cart, setCart] = useState<Cart>(EMPTY)
  const [loaded, setLoaded] = useState(false)
  const [open, setOpen] = useState(false)
  const [category, setCategory] = useState('all')
  const [search, setSearch] = useState('')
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

  const unit = (line: Line) => {
    const product = products.get(line.productId)
    return product ? product.priceCents + product.options.filter((o) => line.optionIds.includes(o.id)).reduce((t, o) => t + o.priceCents, 0) : 0
  }
  const subtotal = cart.lines.reduce((t, line) => t + unit(line) * line.quantity, 0)
  const count = cart.lines.reduce((t, line) => t + line.quantity, 0)
  const words = plain(search.trim())
  const shown = menu.filter((c) => words || category === 'all' || c.id === category).flatMap((c) => c.products)
    .filter((p) => !words || plain(`${p.name} ${p.description}`).includes(words))
  const running = orders.filter((o) => o.delivery === 'waiting' || o.delivery === 'out')

  const add = (product: Product, optionIds: string[]) => {
    navigator.vibrate?.(30)
    const lines = addLine(cart.lines, { productId: product.id, optionIds, doneness: product.asksDoneness ? DEFAULT_DONENESS : undefined })
    setFull(!lines)
    if (lines) edit(lines)
  }

  return (
    <>
      <header className="sticky top-0 z-30 bg-brand-deep text-white shadow-raised">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-3">
          <div className="min-w-0">
            <h1 className="truncate font-display text-2xl font-bold">{about.name}</h1>
            <p className="text-base text-brand-soft">Cardápio digital, entrega</p>
          </div>
          <button type="button" aria-label={`Abrir o carrinho, ${count} ${count === 1 ? 'item' : 'itens'}`} onClick={() => setOpen(true)} className="relative grid size-13 shrink-0 place-items-center rounded-full bg-price transition active:scale-95">
            <Icon name="cart" />
            {count > 0 && <span aria-hidden="true" className="absolute -top-1 -right-1 grid h-6 min-w-6 place-items-center rounded-full bg-white px-1 text-sm font-bold text-ink">{count}</span>}
          </button>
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
        {!view.enabled ? <Notice message="Este estabelecimento não está fazendo entregas agora." />
          : !view.open && <Notice message={`Fechado para pedidos agora.${view.opens ? ` Abre ${openingLabel(view.opens)}.` : ''}`} />}

        {(about.banner || about.logo || about.description) && (
          <section aria-label="Sobre o estabelecimento" className="overflow-hidden rounded-card border border-line bg-card shadow-card">
            {about.banner && <img src={`/imagem/${about.banner}`} alt="" width={1200} height={400} className="aspect-3/1 w-full object-cover" />}
            <div className="flex items-center gap-4 p-4">
              {about.logo && <img src={`/imagem/${about.logo}`} alt="" width={64} height={64} className="size-16 shrink-0 rounded-control border border-line bg-white object-contain" />}
              <p className="min-w-0 text-muted">{about.description || about.name}</p>
            </div>
          </section>
        )}
        {view.enabled && (
          <p className="flex flex-wrap gap-x-5 gap-y-1 font-semibold">
            <span className="flex items-center gap-2"><Icon name="delivery" className="size-5" />{view.feeCents ? `Entrega ${formatPrice(view.feeCents)}` : 'Entrega grátis'}</span>
            {about.prepMinutes > 0 && <span className="flex items-center gap-2"><Icon name="clock" className="size-5" />Preparo de uns {about.prepMinutes} minutos</span>}
          </p>
        )}

        {menu.length > 0 && (
          <>
            <label className="relative block">
              <span className="sr-only">Buscar no cardápio</span>
              <Icon name="search" className="absolute top-1/2 left-4 size-5 -translate-y-1/2 text-muted" />
              <input type="search" placeholder="Buscar no cardápio..." value={search} onChange={(e) => setSearch(e.target.value)} enterKeyHint="search" className="min-h-14 w-full rounded-2xl border border-line bg-card pr-4 pl-12" />
            </label>
            {menu.length > 1 && (
              <div role="group" aria-label="Categorias" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
                {[{ id: 'all', name: 'Todos', emoji: '' }, ...menu].map((c) => {
                  const on = !words && category === c.id
                  return (
                    <button key={c.id} type="button" aria-pressed={on} onClick={() => { setCategory(c.id); setSearch('') }} className={`min-h-12 shrink-0 rounded-full border px-5 font-semibold whitespace-nowrap ${on ? 'border-brand bg-brand text-white shadow-card' : 'border-line bg-card text-muted'}`}><CategoryName category={c} /></button>
                  )
                })}
              </div>
            )}
          </>
        )}
        {full && <Notice message="O carrinho está cheio. Envie este pedido e faça outro." />}
        {locked && <Notice message="Falta terminar o envio do seu pedido. Abra o carrinho e toque em Tentar de novo." />}
        {view.enabled && shown.length === 0 && <p className="py-10 text-center text-muted">{menu.length ? 'Nenhum item encontrado.' : 'O cardápio ainda está vazio.'}</p>}
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((product) => (
            <Card
              key={product.id} product={product} disabled={!loaded || locked || closed}
              quantity={cart.lines.reduce((t, l) => (l.productId === product.id ? t + l.quantity : t), 0)}
              add={(optionIds) => add(product, optionIds)} remove={() => edit(removeOne(cart.lines, product.id))}
            />
          ))}
        </ul>
        <Contact about={about} />
      </main>
      {count > 0 && !open && (
        <div className="fixed inset-x-0 bottom-0 z-20 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <button type="button" onClick={() => setOpen(true)} className="mx-auto flex min-h-16 w-full max-w-5xl items-center justify-between rounded-2xl bg-brand px-6 font-bold text-white shadow-pop transition active:scale-[0.99]">
            <span className="flex items-center gap-3"><Icon name="cart" />{count} {count === 1 ? 'item' : 'itens'}</span>
            <span className="text-xl">{formatPrice(subtotal)}</span>
          </button>
        </div>
      )}
      {open && <Checkout code={code} view={view} cart={cart} update={update} edit={edit} unit={unit} products={products} subtotal={subtotal} closed={closed} close={() => setOpen(false)} />}
    </>
  )
}

function Card({ product, quantity, disabled, add, remove }: {
  product: Product; quantity: number; disabled: boolean; add: (optionIds: string[]) => void; remove: () => void
}) {
  const round = 'grid size-12 place-items-center rounded-full text-2xl font-bold transition active:scale-95 disabled:opacity-60'
  return (
    <li>
      <form
        className="flex h-full flex-col overflow-hidden rounded-card border border-line bg-card shadow-card"
        onSubmit={(event) => { event.preventDefault(); add(new FormData(event.currentTarget).getAll('option').map(String)) }}
      >
        {product.image && <img src={`/imagem/${product.image}`} alt={`Foto de ${product.name}`} loading="lazy" className="h-40 w-full object-cover" />}
        <div className="flex flex-1 flex-col gap-2 p-4">
          <h2 className="font-sans text-xl font-bold break-words">{product.name}</h2>
          {product.description && <p className="line-clamp-2 text-muted">{product.description}</p>}
          {product.options.map((option) => (
            <label key={option.id} className="flex min-h-12 items-center gap-3">
              <input className="size-7 accent-brand" type="checkbox" name="option" value={option.id} />
              {option.name} (+ {formatPrice(option.priceCents)})
            </label>
          ))}
          <div className="mt-auto flex items-center justify-between gap-3 pt-2">
            <span className="text-xl font-bold text-price">{formatPrice(product.priceCents)}</span>
            {quantity === 0 ? (
              <button disabled={disabled} aria-label={`Adicionar ${product.name}`} className="min-h-12 rounded-full bg-brand px-5 font-bold text-white transition active:scale-95 disabled:opacity-60">+ Adicionar</button>
            ) : (
              <span className="flex items-center gap-2">
                <button type="button" disabled={disabled} aria-label={`Tirar um ${product.name}`} onClick={remove} className={`${round} border border-field bg-white`}>−</button>
                <strong className="min-w-6 text-center">{quantity}</strong>
                <button disabled={disabled} aria-label={`Mais um ${product.name}`} className={`${round} bg-brand text-white`}>+</button>
              </span>
            )}
          </div>
        </div>
      </form>
    </li>
  )
}
