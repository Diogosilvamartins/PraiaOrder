import { formatWhatsapp } from '@/features/customer/identity'
import type { About } from '@/features/profile/about'

/** Endereço e WhatsApp que o dono preencheu no perfil. Sem nada preenchido, não aparece. */
export function Contact({ about }: { about: About }) {
  if (!about.whatsapp && !about.address && !about.landmark) return null
  return (
    <footer className="space-y-1 border-t border-line pt-4 text-center text-muted">
      {(about.address || about.landmark) && <p>{[about.address, about.landmark].filter(Boolean).join('. ')}</p>}
      {about.whatsapp && <p><a className="inline-flex min-h-12 items-center font-bold text-brand underline" href={`https://wa.me/${about.whatsapp}`} target="_blank" rel="noopener noreferrer">WhatsApp {formatWhatsapp(about.whatsapp)}</a></p>}
    </footer>
  )
}
