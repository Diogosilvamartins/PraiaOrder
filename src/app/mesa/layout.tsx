import type { Viewport } from 'next'
import type { ReactNode } from 'react'
import { PALETTES } from '@/features/palette'

export const viewport: Viewport = { themeColor: PALETTES.cinza.swatch }

/** O cliente vê sempre o cinza, mesmo num aparelho que já escolheu outra cor: `data-cliente` desliga as paletas no CSS. */
export default function CustomerLayout({ children }: { children: ReactNode }) {
  return <div data-cliente className="contents">{children}</div>
}
