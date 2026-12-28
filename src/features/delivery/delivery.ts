import 'server-only'
import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { cookies } from 'next/headers'
import { z } from 'zod'
import { getDb } from '@/db/client'
import { hashToken, itemsInput } from '@/features/customer/session'
import { identityInput } from '@/features/customer/identity-input'
import { qrImage } from '@/features/qr-image'
import type { DeliveryView, PlaceDeliveryResult, Track, TrackFeed } from './types'

export const DELIVERY_COOKIE = 'praia_delivery'
export const isCode = (code: string) => /^[0-9a-f]{32}$/.test(code)

/** O cookie vale só para o endereço deste estabelecimento, então cada um tem a própria sessão. */
export const deliveryHash = async () => {
  const token = (await cookies()).get(DELIVERY_COOKIE)?.value
  return token ? hashToken(token) : null
}

/** null quando o código não vale. Os pedidos são só os deste aparelho. */
export async function deliveryView(code: string): Promise<DeliveryView | null> {
  if (!isCode(code)) return null
  const [row] = await getDb().execute(sql`select private.delivery_menu(${code}, ${await deliveryHash()}) as view`)
  return row.view as DeliveryView | null
}

const orderInput = identityInput.extend({
  key: z.uuid(),
  address: z.string().trim().max(300),
  reference: z.string().trim().max(200),
  point: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).nullable(),
  pay: z.enum(['online', 'cash', 'card']),
  changeFor: z.number().int().min(1).max(100_000_000).nullable(),
  note: z.string().max(200),
  items: itemsInput,
}).refine((v) => v.point || v.address.length >= 5)

/** Repetir com a mesma `key` devolve o mesmo pedido. Preço, taxa e distância são conferidos no banco. */
export async function placeDelivery(code: string, input: unknown, token: string): Promise<PlaceDeliveryResult> {
  if (!isCode(code)) return { error: 'off' }
  const parsed = orderInput.safeParse(input)
  if (!parsed.success) return { error: 'invalid' }
  const { key, items, note, point, ...dest } = parsed.data
  const [row] = await getDb().execute(sql`
    select private.place_delivery(${code}, ${hashToken(token)}, ${key}::uuid, ${JSON.stringify({ ...dest, ...point })}::jsonb,
      ${JSON.stringify(items)}::jsonb, ${note}) as result`)
  return row.result as PlaceDeliveryResult
}

/** O pedido, só para o aparelho que pediu. Também aplica a aprovação por prazo. */
export async function track(code: string, orderId: string): Promise<Track | null> {
  const hash = await deliveryHash()
  if (!hash || !isCode(code) || !z.uuid().safeParse(orderId).success) return null
  const [row] = await getDb().execute(sql`select private.delivery_track(${code}, ${hash}, ${orderId}) as t`)
  const found = row.t as Track | null
  if (found?.charge?.kind === 'pix' && found.charge.code) found.charge.qr = await qrImage(found.charge.code)
  return found
}

/** `rev` muda quando algo além da posição mudou, e só então a página é redesenhada. */
export function trackFeed({ courier, ...rest }: Track): TrackFeed {
  return { courier, rev: createHash('sha256').update(JSON.stringify(rest)).digest('hex').slice(0, 16) }
}

const found = z.object({ logradouro: z.string(), bairro: z.string(), localidade: z.string(), uf: z.string() })
export type ZipAddress = { street: string; district: string; city: string }

/** Endereço do CEP, pelo ViaCEP. null quando não existe ou o serviço não respondeu: a pessoa digita. */
export async function addressOfZip(zip: string): Promise<ZipAddress | null> {
  try {
    const response = await fetch(`https://viacep.com.br/ws/${zip}/json/`, { signal: AbortSignal.timeout(4_000) })
    const parsed = found.safeParse(await response.json())
    if (!parsed.success) return null
    const { logradouro, bairro, localidade, uf } = parsed.data
    return { street: logradouro.slice(0, 120), district: bairro.slice(0, 80), city: `${localidade.slice(0, 80)}, ${uf.slice(0, 2)}` }
  } catch {
    return null
  }
}
