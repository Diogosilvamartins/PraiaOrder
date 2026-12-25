'use client'
import { useState, type ReactNode } from 'react'
import { Icon } from '@/components/icons'

/** Sem acento e sem maiúscula: "agua" encontra "Água". */
const plain = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()

export function Board({ categories, items }: {
  categories: { id: string; name: string }[]
  items: { id: string; categoryId: string; text: string; card: ReactNode }[]
}) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<string | null>(null)
  const current = categories.some((c) => c.id === category) ? category : null
  const shown = items.filter((i) => (!current || i.categoryId === current) && plain(i.text).includes(plain(query)))
  const chip = (active: boolean) => `min-h-12 rounded-full border px-5 font-medium ${active ? 'border-(--brand) bg-(--brand) text-white' : 'border-(--line) bg-white'}`

  return (
    <>
      <label className="flex max-w-xl items-center gap-3 rounded-xl border border-(--line) bg-white px-4 focus-within:outline-4 focus-within:outline-blue-700">
        <Icon name="search" className="size-5" />
        <input className="min-h-14 w-full outline-none" type="search" aria-label="Buscar item" placeholder="Buscar item…" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <div className="flex flex-wrap gap-3">
        <button type="button" className={chip(!current)} aria-pressed={!current} onClick={() => setCategory(null)}>Todos</button>
        {categories.map((c) => (
          <button key={c.id} type="button" className={chip(current === c.id)} aria-pressed={current === c.id} onClick={() => setCategory(c.id)}>{c.name}</button>
        ))}
      </div>
      {shown.length === 0 && <p>{items.length ? 'Nenhum item com esse filtro.' : 'Nenhum item ainda. Crie uma categoria e depois um item.'}</p>}
      <ul className="grid items-start gap-5 md:grid-cols-2 xl:grid-cols-3">
        {shown.map((i) => <li key={i.id}>{i.card}</li>)}
      </ul>
    </>
  )
}
