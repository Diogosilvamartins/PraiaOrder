import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import type { ReactNode } from 'react'
import { Beach } from '@/app/entrar/beach'
import { EventsStrip } from '@/components/events-strip'
import { Icon, type IconName } from '@/components/icons'
import { LinkButton } from '@/components/ui'
import { env } from '@/env'
import { formatPrice } from '@/features/money'
import { openingLabel, WEEKDAYS } from '@/features/settings/hours'
import { storefront } from '@/features/storefront'

/* eslint-disable @next/next/no-img-element -- já vêm no tamanho certo e com cache definitivo */

type Props = { params: Promise<{ slug: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const shop = await storefront((await params).slug)
  if (!shop) return {}
  const { name, banner, logo } = shop.about
  const description = shop.about.description || `Cardápio, horário e endereço de ${name}.`
  const image = banner ?? logo
  return { metadataBase: new URL(env().APP_URL), title: name, description, openGraph: { title: name, description, images: image ? [`/imagem/${image}`] : [] } }
}

const Info = ({ icon, title, children }: { icon: IconName; title: string; children: ReactNode }) => (
  <div className="space-y-2">
    <span className="mx-auto grid size-14 place-items-center rounded-full bg-brand-soft text-brand"><Icon name={icon} /></span>
    <h3 className="text-xl font-bold">{title}</h3>
    <div className="text-muted">{children}</div>
  </div>
)

/** O que o dono põe no Instagram: quem é, o que serve, quando abre e onde fica. */
export default async function Shop({ params }: Props) {
  const shop = await storefront((await params).slug)
  if (!shop) notFound()
  const { about, menu } = shop
  const menuUrl = `/delivery/${shop.code}`
  const featured = menu.flatMap((c) => c.products).filter((p) => p.image).slice(0, 6)
  const place = [about.address, about.landmark].filter(Boolean).join('. ')
  const situation = shop.open ? 'Aberto agora' : `Fechado agora.${shop.opens ? ` Abre ${openingLabel(shop.opens)}.` : ''}`

  return (
    <>
      <header className="relative isolate overflow-hidden bg-brand-deep text-white">
        <div className="absolute inset-0 -z-10">
          {about.banner ? <img src={`/imagem/${about.banner}`} alt="" className="size-full object-cover" /> : <Beach />}
          <div className="absolute inset-0 bg-linear-to-t from-brand-deep via-brand-deep/80 to-brand-deep/45" />
        </div>
        <div className="mx-auto max-w-3xl space-y-5 px-6 pt-24 pb-24 text-center md:pt-32 md:pb-32">
          {about.logo && <img src={`/imagem/${about.logo}`} alt="" width={96} height={96} className="mx-auto size-24 rounded-card bg-white object-contain shadow-pop" />}
          <h1 className="font-display text-5xl font-bold text-balance break-words md:text-7xl">{about.name}</h1>
          {about.description && <p className="mx-auto max-w-xl text-xl text-pretty">{about.description}</p>}
          <p className="flex items-center justify-center gap-2 font-bold"><Icon name="clock" className="size-5" />{situation}</p>
          <div className="mx-auto flex max-w-md flex-col gap-3 sm:flex-row">
            <LinkButton href={menuUrl} variant="bill"><Icon name="menu" className="size-5" />{shop.delivery ? 'Pedir agora' : 'Ver cardápio'}</LinkButton>
            {about.whatsapp && <LinkButton href={`https://wa.me/${about.whatsapp}`} target="_blank" rel="noopener noreferrer" variant="good"><Icon name="whatsapp" className="size-5" />WhatsApp</LinkButton>}
          </div>
        </div>
        <svg aria-hidden="true" className="absolute inset-x-0 -bottom-px h-10 w-full text-canvas md:h-14" viewBox="0 0 1440 60" preserveAspectRatio="none">
          <path d="M0 60V44C180 8 360 8 540 32S900 60 1080 36 1350 10 1440 24V60Z" fill="currentColor" />
        </svg>
      </header>

      <main>
        <div className="mx-auto max-w-5xl space-y-10 px-4 py-10">
          <EventsStrip events={about.events} />
          {menu.length > 0 && (
            <section aria-labelledby="menu" className="space-y-6">
              <h2 id="menu" className="text-center text-3xl font-bold">Nosso cardápio</h2>
              <ul className="flex flex-wrap justify-center gap-3">
                {menu.map((c) => <li key={c.id}><a href={menuUrl} className="inline-flex min-h-12 items-center gap-2 rounded-full border border-field bg-card px-5 font-semibold hover:bg-brand-soft active:scale-[0.98]">{c.emoji && <span aria-hidden="true">{c.emoji}</span>}{c.name}</a></li>)}
              </ul>
              {featured.length > 0 && (
                <ul className="grid grid-cols-2 gap-4 md:grid-cols-3">
                  {featured.map((p) => (
                    <li key={p.id} className="overflow-hidden rounded-card border border-line bg-card shadow-card">
                      <img src={`/imagem/${p.image}`} alt="" loading="lazy" className="aspect-4/3 w-full object-cover" />
                      <div className="p-4"><p className="font-bold break-words">{p.name}</p><p className="font-bold text-price">{formatPrice(p.priceCents)}</p></div>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mx-auto max-w-xs"><LinkButton href={menuUrl} variant="secondary">Ver o cardápio completo</LinkButton></div>
            </section>
          )}
        </div>

        <section aria-label="Como chegar, horário e como pedir" className="border-t border-line bg-card">
          <div className="mx-auto grid max-w-5xl gap-10 px-6 py-12 text-center md:auto-cols-fr md:grid-flow-col">
            {place && (
              <Info icon="pin" title="Onde fica">
                <p>{place}</p>
                {about.address && <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(about.address)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-12 items-center font-bold text-brand underline">Abrir no mapa</a>}
              </Info>
            )}
            {shop.hours.length > 0 && (
              <Info icon="clock" title="Horário">
                <ul>{shop.hours.map((h) => <li key={h.weekday}>{WEEKDAYS[h.weekday]}, das {h.opens} às {h.closes}</li>)}</ul>
              </Info>
            )}
            <Info icon="qr" title="Como pedir">
              <p>Na mesa, aponte a câmera para o QR: você pede e paga pelo celular, sem aplicativo.{shop.delivery && ' Também entregamos: peça por aqui.'}</p>
            </Info>
          </div>
        </section>
      </main>
      <footer className="bg-brand-deep px-6 py-8 text-center text-white">
        <Icon name="waves" className="mx-auto mb-2 size-7" />
        <p className="font-display text-xl font-bold">{about.name}</p>
      </footer>
    </>
  )
}
