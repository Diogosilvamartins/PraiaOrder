import { DM_Sans, Playfair_Display } from 'next/font/google'
import type { ReactNode } from 'react'
import { logout } from '@/app/entrar/actions'
import { Sidebar, type NavItem } from './sidebar'

const body = DM_Sans({ subsets: ['latin'] })
const display = Playfair_Display({ subsets: ['latin'], variable: '--font-display' })

/** Moldura das telas de quem está logado. */
export function Panel({ subtitle, items, children }: { subtitle: string; items: NavItem[]; children: ReactNode }) {
  return (
    <div className={`painel ${body.className} ${display.variable} min-h-svh lg:flex`}>
      <Sidebar subtitle={subtitle} items={items} logout={logout} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

export function PanelPage({ title, subtitle, actions, narrow, children }: {
  title: string; subtitle?: string; actions?: ReactNode; narrow?: boolean; children: ReactNode
}) {
  return (
    <main className={`space-y-6 p-4 lg:p-10 ${narrow ? 'max-w-2xl' : 'max-w-7xl'}`}>
      <div className="print:hidden">
        <h1 className="font-(family-name:--font-display) text-4xl font-bold">{title}</h1>
        {subtitle && <p className="mt-1 text-[#4b5563]">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap justify-end gap-3 print:hidden">{actions}</div>}
      {children}
    </main>
  )
}
