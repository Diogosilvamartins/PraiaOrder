'use client'
import { useState } from 'react'
import { Badge } from '@/components/ui'
import { formatPercent } from '@/features/menu/pricing'
import { formatPrice } from '@/features/money'
import type { ProductRow } from './types'

const margin = (r: ProductRow) => (r.revenue ? (r.revenue - r.cost) / r.revenue * 100 : 0)
const SORTS = {
  profit: { label: 'Lucro', of: (r: ProductRow) => r.revenue - r.cost },
  quantity: { label: 'Mais vendidos', of: (r: ProductRow) => r.quantity },
  revenue: { label: 'Faturamento', of: (r: ProductRow) => r.revenue },
  margin: { label: 'Margem', of: (r: ProductRow) => (r.complete ? margin(r) : -Infinity) },
}

export function ProfitList({ rows }: { rows: ProductRow[] }) {
  const [sort, setSort] = useState<keyof typeof SORTS>('profit')
  const sorted = rows.toSorted((a, b) => SORTS[sort].of(b) - SORTS[sort].of(a) || a.name.localeCompare(b.name))
  // Sem custo lançado o lucro não é de verdade, então não concorre.
  const best = rows.filter((r) => r.complete && r.revenue > r.cost).toSorted((a, b) => SORTS.profit.of(b) - SORTS.profit.of(a))[0]
  return (
    <div className="space-y-4">
      <div role="group" aria-label="Ordenar por" className="flex gap-2 overflow-x-auto pb-1">
        {Object.entries(SORTS).map(([id, { label }]) => (
          <button key={id} type="button" aria-pressed={sort === id} onClick={() => setSort(id as keyof typeof SORTS)}
            className={`min-h-12 shrink-0 rounded-full border px-4 font-semibold ${sort === id ? 'border-brand bg-brand text-white' : 'border-field bg-white'}`}>{label}</button>
        ))}
      </div>
      <ul className="divide-y divide-line">
        {sorted.map((r) => {
          const cmv = r.revenue ? r.cost / r.revenue * 100 : 0
          return (
            <li key={r.id ?? `x${r.name}`} data-testid={`profit-${r.name}`} className="space-y-1 py-3">
              <span className="flex items-start justify-between gap-3">
                <strong className="min-w-0 break-words">{r.name}</strong>
                {r.complete ? <strong className={`whitespace-nowrap ${r.revenue < r.cost ? 'text-price' : 'text-good'}`}>{formatPrice(r.revenue - r.cost)}</strong> : <span className="text-muted">Sem custo</span>}
              </span>
              <span className="block text-base text-muted">
                {r.quantity === 1 ? '1 vendido' : `${r.quantity} vendidos`}, {formatPrice(r.revenue)}{r.complete && `, custo ${formatPrice(r.cost)}, margem ${formatPercent(margin(r))}`}
              </span>
              <span className="flex flex-wrap gap-1 empty:hidden">
                {r === best && <Badge tone="good">Mais lucro</Badge>}
                {r.complete && r.target !== null && cmv > r.target && <Badge tone="bad">CMV {formatPercent(cmv)}, meta {r.target}%</Badge>}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
