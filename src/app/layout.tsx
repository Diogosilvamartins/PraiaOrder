import type { Metadata, Viewport } from 'next'
import { DM_Sans, Playfair_Display } from 'next/font/google'
import type { ReactNode } from 'react'
import { PALETTES } from '@/features/palette'
import './globals.css'

const body = DM_Sans({ subsets: ['latin'], variable: '--font-body' })
const serif = Playfair_Display({ subsets: ['latin'], variable: '--font-serif' })

export const metadata: Metadata = {
  title: 'Praia Order',
  icons: { icon: '/icons/192.png', apple: '/icons/192.png' },
  appleWebApp: { capable: true, title: 'Praia Order' },
}

// `cover` libera as variáveis de área segura, usadas pelas barras fixas.
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: PALETTES.cinza.swatch }
// Tudo depende de sessão, e o nonce da CSP exige renderização a cada requisição.
export const dynamic = 'force-dynamic'

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="pt-BR" className={`${body.variable} ${serif.variable}`}><body>{children}</body></html>
}
