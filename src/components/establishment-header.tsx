import type { ReactNode } from 'react'
import type { About } from '@/features/profile/about'

/* eslint-disable @next/next/no-img-element -- já vêm no tamanho certo e com cache definitivo */

/** Topo das telas do cliente: capa, logo, nome e apresentação. */
export function EstablishmentHeader({ about, children }: { about: About; children?: ReactNode }) {
  return (
    <header className="overflow-hidden rounded-card bg-linear-to-br from-brand-deep to-brand text-white shadow-raised">
      {about.banner && <img src={`/imagem/${about.banner}`} alt="" width={1200} height={400} className="aspect-3/1 w-full object-cover" />}
      <div className="flex items-center gap-4 p-6">
        {about.logo && <img src={`/imagem/${about.logo}`} alt="" width={80} height={80} className="size-20 shrink-0 rounded-control bg-white object-contain" />}
        <div className="min-w-0">
          <h1 className="font-display text-3xl font-bold break-words">{about.name}</h1>
          {children}
          {about.description && <p className="mt-2 text-brand-soft">{about.description}</p>}
        </div>
      </div>
    </header>
  )
}
