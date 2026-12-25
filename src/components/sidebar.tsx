'use client'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useState } from 'react'
import { Icon, type IconName } from './icons'

export type NavItem = { href: string; label: string; icon: IconName }

const row = 'flex min-h-12 w-full items-center gap-4 rounded-xl px-4 text-left font-medium focus-visible:outline-4 focus-visible:outline-white'

/** Fixa à esquerda no computador; no celular abre por cima pelo botão do topo. */
export function Sidebar({ subtitle, items, logout }: { subtitle: string; items: NavItem[]; logout: () => Promise<void> }) {
  const path = usePathname()
  // Guarda em qual página o menu foi aberto: ao navegar ele fecha sozinho.
  const [openedAt, setOpenedAt] = useState<string | null>(null)
  const open = openedAt === path
  const brand = (
    <span className="flex items-center gap-3">
      <Icon name="waves" className="size-9 text-[#8fd6c4]" />
      <span className="min-w-0">
        <span className="block font-(family-name:--font-display) text-2xl font-bold">Praia Order</span>
        <span className="block truncate text-base text-[#a9d4f5]">{subtitle}</span>
      </span>
    </span>
  )
  const gradient = 'bg-linear-to-br from-[#10345a] to-[#1f6593] text-white print:hidden'

  return (
    <>
      <header className={`${gradient} flex items-center justify-between gap-3 px-4 py-3 lg:hidden`}>
        {brand}
        <button type="button" className="rounded-xl p-3" aria-label="Abrir menu" aria-expanded={open} onClick={() => setOpenedAt(path)}>
          <Icon name="open" className="size-7" />
        </button>
      </header>
      {open && <button type="button" aria-label="Fechar menu" className="fixed inset-0 z-20 bg-black/50 lg:hidden" onClick={() => setOpenedAt(null)} />}
      <aside className={`${gradient} ${open ? 'flex' : 'hidden'} fixed inset-y-0 left-0 z-30 w-72 flex-col gap-6 overflow-y-auto p-4 lg:sticky lg:top-0 lg:flex lg:h-svh lg:shrink-0`}>
        {brand}
        <nav aria-label="Menu do painel" className="flex flex-1 flex-col gap-1">
          {items.map((item) => (
            <Link
              key={item.href} href={item.href} onClick={() => setOpenedAt(null)}
              aria-current={path === item.href ? 'page' : undefined}
              className={`${row} ${path === item.href ? 'bg-white/15 text-white' : 'text-[#d3e6f7] hover:bg-white/10'}`}
            >
              <Icon name={item.icon} />{item.label}
            </Link>
          ))}
          <form action={logout} className="mt-auto pt-4">
            <button className={`${row} text-[#d3e6f7] hover:bg-white/10`}><Icon name="logout" />Sair</button>
          </form>
        </nav>
      </aside>
    </>
  )
}
