'use client'
import { useState } from 'react'
import { CategoryName } from '@/components/category-name'
import { Icon } from '@/components/icons'
import type { CustomerView } from '@/features/customer/session'
import { formatPrice } from '@/features/money'
import { DEFAULT_DONENESS, DONENESS } from '@/features/orders/doneness'
import type { Line } from './cart'

export type Product = CustomerView['menu'][number]['products'][number]
type Adding = Pick<Line, 'optionIds' | 'doneness'>
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** Cardápio do cliente, na mesa e no delivery: busca, categorias e itens. Sem `add`, só mostra. */
export function Catalog({ menu, lines, disabled, add, remove }: {
  menu: CustomerView['menu']; lines: Line[]; disabled: boolean; add?: (product: Product, adding: Adding) => void; remove: (product: Product) => void
}) {
  const [category, setCategory] = useState('all')
  const [search, setSearch] = useState('')
  const words = plain(search.trim())
  const shown = menu.filter((c) => words || category === 'all' || c.id === category).flatMap((c) => c.products)
    .filter((p) => !words || plain(`${p.name} ${p.description}`).includes(words))
  if (!menu.length) return <p className="py-10 text-center text-muted">O cardápio ainda está vazio.</p>
  return (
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
      {shown.length === 0 && <p className="py-10 text-center text-muted">Nenhum item encontrado.</p>}
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {shown.map((product) => (
          <Card
            key={product.id} product={product} disabled={disabled} add={add} remove={remove}
            quantity={lines.reduce((t, l) => (l.productId === product.id ? t + l.quantity : t), 0)}
          />
        ))}
      </ul>
    </>
  )
}

function Card({ product, quantity, disabled, add, remove }: {
  product: Product; quantity: number; disabled: boolean; add?: (product: Product, adding: Adding) => void; remove: (product: Product) => void
}) {
  const round = 'grid size-12 place-items-center rounded-full text-2xl font-bold transition active:scale-95 disabled:opacity-60'
  return (
    <li>
      <form
        className={`flex h-full flex-col overflow-hidden rounded-card bg-card shadow-card ${quantity ? 'border-2 border-brand' : 'border border-line'}`}
        onSubmit={(event) => {
          event.preventDefault()
          const form = new FormData(event.currentTarget)
          add?.(product, { optionIds: form.getAll('option').map(String), doneness: form.get('doneness')?.toString() })
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- já vem no tamanho certo e com cache definitivo */}
        {product.image && <img src={`/imagem/${product.image}`} alt={`Foto de ${product.name}`} loading="lazy" className="h-40 w-full object-cover" />}
        <div className="flex flex-1 flex-col gap-2 p-4">
          <h2 className="font-sans text-xl font-bold break-words">{product.name}</h2>
          {product.description && <p className="line-clamp-2 text-muted">{product.description}</p>}
          {add && product.options.map((option) => (
            <label key={option.id} className="flex min-h-12 items-center gap-3">
              <input className="size-7 accent-brand" type="checkbox" name="option" value={option.id} />
              {option.name} (+ {formatPrice(option.priceCents)})
            </label>
          ))}
          {add && product.asksDoneness && (
            <fieldset>
              <legend className="font-semibold">Ponto da carne</legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {DONENESS.map((point) => (
                  <label key={point} className="flex min-h-12 cursor-pointer items-center rounded-full border border-field bg-white px-4 font-semibold has-checked:border-brand has-checked:bg-brand has-checked:text-white has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand-deep">
                    <input type="radio" name="doneness" value={point} defaultChecked={point === DEFAULT_DONENESS} className="sr-only" />{point}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <div className="mt-auto flex min-h-12 items-center justify-between gap-3 pt-2">
            <span className="text-xl font-bold text-price">{formatPrice(product.priceCents)}</span>
            {add && (quantity === 0 ? (
              <button disabled={disabled} aria-label={`Adicionar ${product.name}`} className="min-h-12 rounded-full bg-brand px-5 font-bold text-white transition active:scale-95 disabled:opacity-60">+ Adicionar</button>
            ) : (
              <span className="flex items-center gap-2">
                <button type="button" disabled={disabled} aria-label={`Tirar um ${product.name}`} onClick={() => remove(product)} className={`${round} border border-field bg-white`}>−</button>
                <strong className="min-w-6 text-center">{quantity}</strong>
                <button disabled={disabled} aria-label={`Mais um ${product.name}`} className={`${round} bg-brand text-white`}>+</button>
              </span>
            ))}
          </div>
        </div>
      </form>
    </li>
  )
}

/** Barra fixa embaixo, que abre o carrinho. */
export function CartBar({ count, cents, onClick }: { count: number; cents: number; onClick: () => void }) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-20 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <button type="button" onClick={onClick} className="mx-auto flex min-h-16 w-full max-w-5xl items-center justify-between rounded-2xl bg-brand px-6 font-bold text-white shadow-pop transition active:scale-[0.99]">
        <span className="flex items-center gap-3"><Icon name="cart" />{count} {count === 1 ? 'item' : 'itens'}</span>
        <span className="text-xl">{formatPrice(cents)}</span>
      </button>
    </div>
  )
}
