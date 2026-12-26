'use client'
import { Icon } from '@/components/icons'
import { formatPrice } from '@/features/money'
import { DEFAULT_DONENESS, DONENESS } from '@/features/orders/doneness'
import { DRINK_NOTES, setQuantity, toggleNote, type Cart, type Line } from './cart'
import type { Product } from './catalog'

/** Preço de uma unidade, com os adicionais escolhidos. */
export function unitCents(products: Map<string, Product>, line: Line) {
  const product = products.get(line.productId)
  return product ? product.priceCents + product.options.filter((o) => line.optionIds.includes(o.id)).reduce((t, o) => t + o.priceCents, 0) : 0
}

/** Itens do carrinho, com quantidade e ponto da carne. As observações de bebida só aparecem com bebida nele. */
export function CartLines({ cart, products, locked, edit }: {
  cart: Cart; products: Map<string, Product>; locked: boolean; edit: (lines: Line[], note?: string) => void
}) {
  const round = 'grid size-12 shrink-0 place-items-center rounded-full text-xl font-bold disabled:opacity-60'
  const chip = (on: boolean) => `min-h-12 rounded-full border px-4 font-semibold disabled:opacity-60 ${on ? 'border-brand bg-brand text-white' : 'border-field bg-white'}`
  return (
    <>
      <ul aria-label="Itens" className="space-y-3">
        {cart.lines.map((line) => {
          const product = products.get(line.productId)
          const name = product?.name ?? 'Item indisponível'
          const extras = product?.options.filter((o) => line.optionIds.includes(o.id)).map((o) => o.name) ?? []
          const unit = unitCents(products, line)
          return (
            <li key={line.id} className="card space-y-3 p-4!">
              <div className="flex items-start justify-between gap-3">
                <p className="min-w-0"><strong className="block break-words">{name}</strong><span className="text-muted">{[...extras, `${formatPrice(unit)} cada`].join(', ')}</span></p>
                <strong className="whitespace-nowrap">{formatPrice(unit * line.quantity)}</strong>
              </div>
              {product?.asksDoneness && (
                <div role="group" aria-label={`Ponto da carne, ${name}`} className="flex flex-wrap gap-2">
                  {DONENESS.map((value) => {
                    const on = (line.doneness ?? DEFAULT_DONENESS) === value
                    return <button key={value} type="button" disabled={locked} aria-pressed={on} onClick={() => edit(cart.lines.map((l) => (l.id === line.id ? { ...l, doneness: value } : l)))} className={chip(on)}>{value}</button>
                  })}
                </div>
              )}
              <div className="flex items-center gap-3">
                <button type="button" disabled={locked} aria-label={`Menos um ${name}`} onClick={() => edit(setQuantity(cart.lines, line.id, line.quantity - 1))} className={`${round} border border-field bg-white`}>−</button>
                <strong className="min-w-6 text-center">{line.quantity}</strong>
                <button type="button" disabled={locked || !product} aria-label={`Mais um ${name} no carrinho`} onClick={() => edit(setQuantity(cart.lines, line.id, line.quantity + 1))} className={`${round} bg-brand text-white`}>+</button>
                <button type="button" disabled={locked} aria-label={`Tirar ${name} do carrinho`} onClick={() => edit(setQuantity(cart.lines, line.id, 0))} className={`${round} ml-auto text-price`}><Icon name="trash" /></button>
              </div>
            </li>
          )
        })}
      </ul>
      {cart.lines.some((l) => products.get(l.productId)?.station === 'bar') && (
        <div role="group" aria-label="Bebidas" className="flex flex-wrap gap-2">
          {DRINK_NOTES.map((text) => {
            const on = cart.note.split(', ').includes(text)
            return <button key={text} type="button" aria-pressed={on} disabled={locked} onClick={() => edit(cart.lines, toggleNote(cart.note, text))} className={chip(on)}>{text}</button>
          })}
        </div>
      )}
    </>
  )
}
