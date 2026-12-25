import type { ReactNode } from 'react'
import { logout } from '@/app/entrar/actions'
import { Sidebar, type NavItem } from './sidebar'

/** Moldura das telas de quem está logado. */
export function Panel({ subtitle, items, children }: { subtitle: string; items: NavItem[]; children: ReactNode }) {
  return (
    <div className="min-h-dvh lg:flex">
      <Sidebar subtitle={subtitle} items={items} logout={logout} />
      <div id="conteudo" className="min-w-0 flex-1 pb-24 lg:pb-0">{children}</div>
    </div>
  )
}

export function PanelPage({ title, subtitle, actions, narrow, children }: {
  title: string; subtitle?: string; actions?: ReactNode; narrow?: boolean; children: ReactNode
}) {
  return (
    <main className={`mx-auto space-y-6 p-4 md:p-6 lg:p-10 ${narrow ? 'max-w-3xl' : 'max-w-7xl'}`}>
      <div className="flex flex-wrap items-end justify-between gap-4 print:hidden">
        <div>
          <h1 className="font-display text-4xl font-bold">{title}</h1>
          {subtitle && <p className="mt-1 text-muted">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-3">{actions}</div>}
      </div>
      {children}
    </main>
  )
}
