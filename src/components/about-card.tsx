import type { About } from '@/features/profile/about'

/* eslint-disable @next/next/no-img-element -- já vêm no tamanho certo e com cache definitivo */

/** Capa, logo e apresentação, no topo do cardápio. Sem nada disso, não aparece. */
export function AboutCard({ about }: { about: About }) {
  if (!about.banner && !about.logo && !about.description) return null
  return (
    <section aria-label="Sobre o estabelecimento" className="overflow-hidden rounded-card border border-line bg-card shadow-card">
      {about.banner && <img src={`/imagem/${about.banner}`} alt="" width={1200} height={400} className="aspect-3/1 w-full object-cover" />}
      <div className="flex items-center gap-4 p-4">
        {about.logo && <img src={`/imagem/${about.logo}`} alt="" width={64} height={64} className="size-16 shrink-0 rounded-control border border-line bg-white object-contain" />}
        <p className="min-w-0 text-muted">{about.description || about.name}</p>
      </div>
    </section>
  )
}
