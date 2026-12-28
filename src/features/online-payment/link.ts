import 'server-only'
import { createHash, randomBytes } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from '@/db/client'

/** Sem I, L, O e U: o código é lido numa tela e digitado em outra. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
/** O identificador público (5 bytes) e a parte secreta (16 bytes, 128 bits), já em letras. */
const ID_LENGTH = 8
const SECRET_LENGTH = 26
const CODE = new RegExp(`^[${ALPHABET}]{${ID_LENGTH + SECRET_LENGTH}}$`)

const input = z.strictObject({ code: z.string().max(80).optional() })

export type LinkResult =
  /** `code` e `until` só na geração. */
  | { result: 'ok'; code?: string; until?: string }
  | { result: 'invalid' | 'session' | 'too_many' }

function encode(bytes: Buffer) {
  let bits = 0
  let value = 0
  let text = ''
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xfff
    for (bits += 8; bits >= 5; bits -= 5) text += ALPHABET[(value >> (bits - 5)) & 31]
  }
  return bits ? text + ALPHABET[(value << (5 - bits)) & 31] : text
}

const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('hex')

/** Aceita minúsculas, espaços e hifens, e as letras que se confundem com 0 e 1. */
const typed = (code: string) => code.toUpperCase().replace(/[\s-]/g, '').replaceAll('O', '0').replace(/[IL]/g, '1')

/**
 * Sem `code`, gera um para a parcela da sessão; com ele, liga esta sessão à parcela (CT-08). Os limites e a
 * validade são do banco, que só recebe o hash da parte secreta.
 */
export async function linkDevice(hash: string, body: unknown): Promise<LinkResult> {
  const parsed = input.safeParse(body)
  if (!parsed.success) return { result: 'invalid' }
  if (parsed.data.code === undefined) {
    const id = encode(randomBytes(5))
    const secret = encode(randomBytes(16))
    const [row] = await getDb().execute(sql`select private.new_intent_code(${hash}, ${id}, ${hashSecret(secret)}) as r`)
    const made = row.r as LinkResult
    if (made.result !== 'ok') return made
    return { ...made, code: (id + secret).match(/.{1,4}/g)!.join('-') }
  }
  const code = typed(parsed.data.code)
  if (!CODE.test(code)) return { result: 'invalid' }
  const [row] = await getDb().execute(sql`select private.use_intent_code(${hash}, ${code.slice(0, ID_LENGTH)}, ${hashSecret(code.slice(ID_LENGTH))}) as r`)
  return { result: row.r as LinkResult['result'] }
}
