'use client'
import { usePathname } from 'next/navigation'
import type { ReactNode } from 'react'
import { Icon, type IconName } from '@/components/icons'
import { useRemembered } from '@/components/remembered'
import { Empty } from '@/components/ui'

type Filter = 'all' | 'low' | 'expired'
const CARDS: { id: Filter; label: string; icon: IconName; alert: string }[] = [
  { id: 'all', label: 'Insumos', icon: 'box', alert: '' },
  { id: 'low', label: 'Estoque baixo', icon: 'alert', alert: 'text-warn' },
  { id: 'expired', label: 'Vencidos', icon: 'clock', alert: 'text-price' },
]
const plain = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()

export function StockBoard({ items }: { items: { id: string; name: string; low: boolean; expired: boolean; card: ReactNode }[] }) {
  const path = usePathname()
  const [query, setQuery] = useRemembered(`busca:${path}`, '')
  const [filter, setFilter] = useRemembered<Filter>(`filtro:${path}`, 'all')
  const count = { all: items.length, low: items.filter((i) => i.low).length, expired: items.filter((i) => i.expired).length }
  const shown = items.filter((i) => (filter === 'all' || i[filter]) && plain(i.name).includes(plain(query)))
  if (!items.length) return <Empty title="Nenhum insumo ainda"><p>Toque em “Novo insumo” e diga o que você compra. Depois, no lápis de cada prato, some os insumos: a baixa passa a ser automática.</p></Empty>
  return (
    <>
      <div role="group" aria-label="Filtrar insumos" className="grid grid-cols-3 gap-3">
        {CARDS.map((c) => (
          <button key={c.id} type="button" aria-pressed={filter === c.id} onClick={() => setFilter(filter === c.id ? 'all' : c.id)}
            className={`card card-link flex flex-col items-start gap-1 p-4! text-left ${filter === c.id ? 'border-brand! ring-2 ring-brand' : ''}`}>
            <Icon name={c.icon} className={`size-7 ${count[c.id] ? c.alert : 'text-muted'}`} />
            <strong className="font-display text-3xl">{count[c.id]}</strong>
            <span className="text-base leading-tight text-muted">{c.label}</span>
          </button>
        ))}
      </div>
      <label className="card flex items-center gap-3 py-0! focus-within:outline-3 focus-within:outline-brand-deep">
        <Icon name="search" className="size-5 text-muted" />
        <input className="min-h-14 w-full outline-none" type="search" aria-label="Buscar insumo" placeholder="Buscar insumo…" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      {shown.length === 0 && (
        <Empty title={filter === 'low' ? 'Nada acabando' : filter === 'expired' ? 'Nada vencido' : 'Nenhum insumo com esse nome'}>
          <button type="button" className="min-h-12 font-bold text-brand underline" onClick={() => { setQuery(''); setFilter('all') }}>Ver todos</button>
        </Empty>
      )}
      <ul className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">{shown.map((i) => <li key={i.id}>{i.card}</li>)}</ul>
    </>
  )
}
