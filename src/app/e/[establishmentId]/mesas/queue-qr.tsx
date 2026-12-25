import { env } from '@/env'
import { qrImage } from '@/features/qr-image'

export async function QueueQr({ code }: { code: string }) {
  const url = new URL(`/espera/${code}`, env().APP_URL).href
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="mx-auto w-52 rounded-control border border-line bg-white p-1" src={await qrImage(url)} alt="QR da lista de espera" />
      <a className="block text-center text-sm break-all text-brand underline print:hidden" href={url}>{url}</a>
    </>
  )
}
