import type { Metadata, Viewport } from 'next'
import { DM_Sans, Playfair_Display } from 'next/font/google'
import { cookies } from 'next/headers'
import type { ReactNode } from 'react'
import { PALETTE_COOKIE, PALETTES, paletteOf } from '@/features/palette'
import './globals.css'

const body = DM_Sans({ subsets: ['latin'], variable: '--font-body' })
const serif = Playfair_Display({ subsets: ['latin'], variable: '--font-serif' })

// Ainda não há ícone; `data:,` evita o 404 de /favicon.ico.
export const metadata: Metadata = { title: 'Praia Order', icons: { icon: 'data:,' } }
const palette = async () => paletteOf((await cookies()).get(PALETTE_COOKIE)?.value)

// `cover` libera as variáveis de área segura, usadas pelas barras fixas.
export async function generateViewport(): Promise<Viewport> {
  return { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: PALETTES[await palette()].swatch }
}
// Tudo depende de sessão, e o nonce da CSP exige renderização a cada requisição.
export const dynamic = 'force-dynamic'

export default async function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="pt-BR" data-paleta={await palette()} className={`${body.variable} ${serif.variable}`}><body>{children}</body></html>
}
