import { CopyButton } from '@/components/copy-button'
import { env } from '@/env'
import { qrImage } from '@/features/qr-image'

/** O endereço que o dono divulga. */
export async function DeliveryLink({ code }: { code: string }) {
  const url = new URL(`/delivery/${code}`, env().APP_URL).href
  return (
    <section aria-labelledby="link" className="card space-y-4">
      <h2 id="link" className="text-2xl font-bold">Link do seu delivery</h2>
      <p>Mande no WhatsApp e coloque no Instagram. O cliente pede e acompanha a entrega por ele, sem aplicativo e sem senha.</p>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="mx-auto w-52 rounded-control border border-line bg-white p-1" src={await qrImage(url)} alt="QR do delivery" />
      <a className="block text-center text-base break-all text-brand underline" href={url} target="_blank" rel="noopener noreferrer">{url}</a>
      <div className="flex justify-center"><CopyButton text={url}>Copiar link</CopyButton></div>
    </section>
  )
}
