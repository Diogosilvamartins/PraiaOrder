'use client'
import Link, { useLinkStatus } from 'next/link'
import { usePathname } from 'next/navigation'
import { useState } from 'react'
import { Icon, type IconName } from './icons'
import { PalettePicker } from './palette-picker'

/** Subpáginas, como Mesas > Lista de espera, também marcam o item. O Início (`/e/<id>`) só na própria página. */
const isCurrent = (path: string, href: string) => path === href || (href.split('/').length > 3 && path.startsWith(`${href}/`))

export type NavItem = { href: string; label: string; icon: IconName; short?: boolean }

const row = 'flex min-h-12 w-full items-center gap-4 rounded-control px-4 text-left font-medium transition duration-150 focus-visible:outline-white active:scale-[0.98]'

/** Sinal de carregando no próprio item tocado. `loading.tsx` não serve aqui: mudaria o 404 para 200 e fecharia as gavetas. */
function Loading() {
  const { pending } = useLinkStatus()
  return pending ? <span role="status" aria-label="Carregando" className="ml-auto size-5 animate-spin rounded-full border-2 border-current border-t-transparent" /> : null
}

/** Fixa à esquerda no computador. No celular há atalhos embaixo e o menu completo em gaveta. */
export function Sidebar({ subtitle, items, logout }: { subtitle: string; items: NavItem[]; logout: () => Promise<void> }) {
  const path = usePathname()
  // Guarda em qual página o menu foi aberto: ao navegar ele fecha sozinho.
  const [openedAt, setOpenedAt] = useState<string | null>(null)
  const open = openedAt === path
  const brand = (
    <span className="flex min-w-0 items-center gap-3">
      <span className="rounded-control bg-white/10 p-2"><Icon name="waves" className="size-7 text-brand-soft" /></span>
      <span className="min-w-0">
        <span className="block font-display text-2xl leading-tight font-bold">Praia Order</span>
        <span className="block truncate text-base text-brand-soft">{subtitle}</span>
      </span>
    </span>
  )
  const gradient = 'bg-linear-to-br from-brand-deep to-brand text-white print:hidden'
  const shortcuts = items.filter((i) => i.short).slice(0, 4)

  return (
    <>
      <a href="#conteudo" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-white focus:p-3">Pular para o conteúdo</a>
      <header className={`${gradient} sticky top-0 z-10 flex items-center justify-between gap-3 px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))] shadow-raised lg:hidden`}>
        {brand}
        <button type="button" className="rounded-control p-3" aria-label="Abrir menu" aria-expanded={open} onClick={() => setOpenedAt(path)}>
          <Icon name="open" className="size-7" />
        </button>
      </header>
      {open && <button type="button" aria-label="Fechar menu" className="fixed inset-0 z-20 bg-brand-deep/60 lg:hidden" onClick={() => setOpenedAt(null)} />}
      <aside className={`${gradient} ${open ? 'flex' : 'hidden'} pb-safe fixed inset-y-0 left-0 z-30 w-72 flex-col gap-6 overflow-y-auto p-4 lg:sticky lg:top-0 lg:flex lg:h-dvh lg:shrink-0`}>
        {brand}
        <nav aria-label="Menu do painel" className="flex flex-1 flex-col gap-1">
          {items.map((item) => (
            <Link
              key={item.href} href={item.href} onClick={() => setOpenedAt(null)}
              aria-current={isCurrent(path, item.href) ? 'page' : undefined}
              className={`${row} ${isCurrent(path, item.href) ? 'bg-white/15 text-white shadow-card' : 'text-brand-soft hover:bg-white/10'}`}
            >
              <Icon name={item.icon} />{item.label}<Loading />
            </Link>
          ))}
          <div className="mt-auto pt-4"><PalettePicker /></div>
          <form action={logout}>
            <button className={`${row} text-brand-soft hover:bg-white/10`}><Icon name="logout" />Sair</button>
          </form>
        </nav>
      </aside>
      {shortcuts.length > 1 && (
        <nav aria-label="Atalhos" className="pb-safe fixed inset-x-0 bottom-0 z-10 grid auto-cols-fr grid-flow-col border-t border-line bg-white shadow-raised lg:hidden print:hidden">
          {shortcuts.map((item) => (
            <Link
              key={item.href} href={item.href} aria-current={isCurrent(path, item.href) ? 'page' : undefined}
              className={`flex min-h-16 flex-col items-center justify-center text-sm font-semibold ${isCurrent(path, item.href) ? 'text-brand' : 'text-muted'}`}
            >
              <span className={`rounded-full px-4 py-0.5 ${isCurrent(path, item.href) ? 'bg-brand-soft' : ''}`}><Icon name={item.icon} /></span>
              {item.label}
            </Link>
          ))}
        </nav>
      )}
    </>
  )
}
