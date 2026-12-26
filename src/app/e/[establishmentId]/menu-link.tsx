import { CopyButton } from '@/components/copy-button'
import { env } from '@/env'
import { qrImage } from '@/features/qr-image'

/** O endereço que o dono divulga. Sem delivery ligado, ele mostra só o cardápio. */
export async function MenuLink({ code, delivery }: { code: string; delivery: boolean }) {
  const url = new URL(`/delivery/${code}`, env().APP_URL).href
  return (
    <section aria-labelledby="link" className="card space-y-4">
      <h2 id="link" className="text-2xl font-bold">{delivery ? 'Link do seu delivery' : 'Cardápio digital'}</h2>
      <p>Mande no WhatsApp e coloque no Instagram. {delivery ? 'O cliente pede e acompanha a entrega por ele, sem aplicativo e sem senha.' : 'O cliente vê os itens e os preços. Para pedir, ele lê o QR da mesa.'}</p>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="mx-auto w-52 rounded-control border border-line bg-white p-1" src={await qrImage(url)} alt={delivery ? 'QR do delivery' : 'QR do cardápio'} />
      <a className="block text-center text-base break-all text-brand underline" href={url} target="_blank" rel="noopener noreferrer">{url}</a>
      <div className="flex justify-center"><CopyButton text={url}>Copiar link</CopyButton></div>
    </section>
  )
}

/** A página de apresentação, para a bio do Instagram. */
export function StoreLink({ slug }: { slug: string }) {
  const url = new URL(`/loja/${slug}`, env().APP_URL).href
  return (
    <section aria-labelledby="store" className="card space-y-4">
      <h2 id="store" className="text-2xl font-bold">Página do estabelecimento</h2>
      <p>Capa, descrição, eventos, pratos com foto, horário e endereço numa página só. Coloque na bio do Instagram.</p>
      <a className="block text-center text-base break-all text-brand underline" href={url} target="_blank" rel="noopener noreferrer">{url}</a>
      <div className="flex justify-center"><CopyButton text={url}>Copiar endereço</CopyButton></div>
    </section>
  )
}
