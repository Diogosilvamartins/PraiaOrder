import type { Metadata, Viewport } from 'next'
import type { ReactNode } from 'react'
import './globals.css'

// Ainda não há ícone; `data:,` evita o 404 de /favicon.ico.
export const metadata: Metadata = { title: 'Praia Order', icons: { icon: 'data:,' } }
export const viewport: Viewport = { width: 'device-width', initialScale: 1 }
// Tudo depende de sessão, e o nonce da CSP exige renderização a cada requisição.
export const dynamic = 'force-dynamic'

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="pt-BR"><body>{children}</body></html>
}
