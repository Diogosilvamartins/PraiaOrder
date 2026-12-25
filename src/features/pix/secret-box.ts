import 'server-only'
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { env } from '@/env'

// Chave própria, derivada do segredo do app. Trocar BETTER_AUTH_SECRET obriga cada dono a conectar de novo.
const key = () => Buffer.from(hkdfSync('sha256', env().BETTER_AUTH_SECRET, '', 'praia-order/mercado-pago/v1', 32))

/** Cifra (AES-256-GCM) preso ao `owner`: o texto copiado para outro estabelecimento não abre. */
export function seal(text: string, owner: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(), iv).setAAD(Buffer.from(owner))
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
}

export function open(sealed: string, owner: string): string {
  const raw = Buffer.from(sealed, 'base64url')
  const decipher = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12), { authTagLength: 16 })
    .setAAD(Buffer.from(owner)).setAuthTag(raw.subarray(12, 28))
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
}
