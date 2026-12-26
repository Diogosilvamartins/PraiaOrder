'use client'
import { usePathname } from 'next/navigation'
import { useEffect, type ReactNode } from 'react'
import { CategoryName } from '@/components/category-name'
import { Icon } from '@/components/icons'
import { useRemembered } from '@/components/remembered'
import { Empty } from '@/components/ui'

/** Sem acento e sem maiúscula: "agua" encontra "Água". */
const plain = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()

export function Board({ categories, items, initial }: {
  categories: { id: string; name: string; emoji: string; active: boolean }[]
  items: { id: string; categoryId: string; text: string; card: ReactNode }[]
  initial: { q: string; category: string | null }
}) {
  const path = usePathname()
  const [query, setQuery] = useRemembered(`busca:${path}`, initial.q)
  const [category, setCategory] = useRemembered(`categoria:${path}`, initial.category)
  const current = categories.some((c) => c.id === category) ? category : null
  const shown = items.filter((i) => (!current || i.categoryId === current) && plain(i.text).includes(plain(query)))

  // O filtro fica no endereço, para recarregar ou compartilhar. Espera a pessoa parar de digitar.
  useEffect(() => {
    const timer = setTimeout(() => {
      const url = new URL(window.location.href)
      const set = (key: string, value: string | null) => (value ? url.searchParams.set(key, value) : url.searchParams.delete(key))
      set('q', query)
      set('categoria', current)
      // Só mexe no endereço quando o filtro mudou: a resposta do servidor (`m`) fica para a gaveta.
      const before = new URL(window.location.href).searchParams
      if (query !== (before.get('q') ?? '') || current !== before.get('categoria')) window.history.replaceState(null, '', url)
    }, 300)
    return () => clearTimeout(timer)
  }, [query, current])

  const chip = (active: boolean) => `min-h-12 rounded-full border px-5 font-semibold transition active:scale-95 ${active ? 'border-brand bg-brand text-white shadow-card' : 'border-line bg-white hover:bg-brand-soft'}`

  if (!items.length) {
    return <Empty title="Seu cardápio está vazio"><p>Crie uma categoria em “Categorias” e depois o primeiro item em “Novo item”.</p></Empty>
  }
  return (
    <>
      <div className="card space-y-4">
        <label className="flex items-center gap-3 rounded-control border border-field bg-white px-4 focus-within:outline-3 focus-within:outline-brand-deep">
          <Icon name="search" className="size-5 text-muted" />
          <input className="min-h-12 w-full outline-none" type="search" aria-label="Buscar item" placeholder="Buscar item…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="flex gap-2 overflow-x-auto pb-1 md:flex-wrap">
          <button type="button" className={chip(!current)} aria-pressed={!current} onClick={() => setCategory(null)}>Todos</button>
          {categories.map((c) => (
            <button key={c.id} type="button" className={`${chip(current === c.id)} shrink-0`} aria-pressed={current === c.id} onClick={() => setCategory(c.id)}><CategoryName category={c} />{!c.active && ' (desligada)'}</button>
          ))}
        </div>
      </div>
      {shown.length === 0 && (
        <Empty title="Nada com esse filtro">
          <button type="button" className="font-bold text-brand underline" onClick={() => { setQuery(''); setCategory(null) }}>Limpar filtro</button>
        </Empty>
      )}
      <ul className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {shown.map((i) => <li key={i.id}>{i.card}</li>)}
      </ul>
    </>
  )
}
