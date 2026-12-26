'use client'
import { useState } from 'react'
import { formatPrice } from '@/features/money'
import type { Column } from './period'

// Par conferido para daltonismo e contraste sobre branco. Custo e lucro têm sempre a mesma cor.
const COST = 'bg-[#c2571f]', PROFIT = 'bg-[#0a7a9c]'

export function Legend() {
  return (
    <ul className="flex gap-4 text-base text-muted">
      {[[COST, 'Custo'], [PROFIT, 'Lucro']].map(([color, label]) => <li key={label} className="flex items-center gap-2"><span className={`size-3 rounded-sm ${color}`} />{label}</li>)}
    </ul>
  )
}

/** Custo embaixo e lucro em cima: a barra inteira é a receita. Se o custo passa da receita, ela fica toda na cor do custo. */
export function RevenueChart({ columns }: { columns: Column[] }) {
  const lastSale = columns.findLast((c) => c.orders > 0)
  const [picked, setPicked] = useState(lastSale?.key)
  const top = Math.max(...columns.map((c) => c.revenue), 1)
  const now = columns.find((c) => c.key === picked) ?? lastSale ?? columns[0]
  const marks = new Set([0, Math.floor((columns.length - 1) / 2), columns.length - 1])
  return (
    <figure className="space-y-3">
      <figcaption aria-live="polite" className="rounded-control bg-brand-soft px-4 py-3">
        <strong className="block first-letter:uppercase">{now.title}: {formatPrice(now.revenue)}</strong>
        <span className="text-base text-muted">Custo {formatPrice(now.cost)}, lucro {formatPrice(now.revenue - now.cost)}, {now.orders === 1 ? '1 pedido' : `${now.orders} pedidos`}</span>
      </figcaption>
      <div role="group" aria-label="Receita por dia" className="flex h-44 items-end border-b border-field">
        {columns.map((c) => (
          <button key={c.key} type="button" aria-pressed={c === now} aria-label={`${c.title}: ${formatPrice(c.revenue)}`}
            onClick={() => setPicked(c.key)} onPointerEnter={(e) => { if (e.pointerType === 'mouse') setPicked(c.key) }}
            className={`flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-t-md px-px ${c === now ? 'bg-brand-soft' : ''}`}>
            {c.revenue > 0 && (
              <span className="flex w-full max-w-8 flex-col gap-0.5 overflow-hidden rounded-t-sm" style={{ height: `${Math.max(c.revenue / top * 100, 2)}%` }}>
                {c.revenue > c.cost && <span className={PROFIT} style={{ flexGrow: c.revenue - c.cost }} />}
                {c.cost > 0 && <span className={COST} style={{ flexGrow: Math.min(c.cost, c.revenue) }} />}
              </span>
            )}
          </button>
        ))}
      </div>
      <div aria-hidden="true" className="flex justify-between text-base text-muted">{columns.filter((_, i) => marks.has(i)).map((c) => <span key={c.key}>{c.label}</span>)}</div>
      <Legend />
    </figure>
  )
}

/** Barras deitadas, da maior para a menor. Com `cost`, a mesma divisão de custo e lucro. */
export function Bars({ rows }: { rows: { name: string; cents: number; cost?: number }[] }) {
  const top = Math.max(...rows.map((r) => r.cents), 1)
  return (
    <ul className="space-y-3">
      {rows.map((r) => (
        <li key={r.name}>
          <span className="flex justify-between gap-3"><span className="min-w-0 break-words">{r.name}</span><strong className="whitespace-nowrap">{formatPrice(r.cents)}</strong></span>
          <span className="mt-1 flex h-3 gap-0.5 overflow-hidden rounded-r-sm" style={{ width: `${Math.max(r.cents / top * 100, 1)}%` }}>
            {r.cost === undefined ? <span className="flex-1 bg-brand" /> : (
              <>
                {r.cost > 0 && <span className={COST} style={{ flexGrow: Math.min(r.cost, r.cents) }} />}
                {r.cents > r.cost && <span className={PROFIT} style={{ flexGrow: r.cents - r.cost }} />}
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  )
}
