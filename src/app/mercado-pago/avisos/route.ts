import { after, NextResponse, type NextRequest } from 'next/server'
import { env } from '@/env'
import { reconcileNotice, safeMessage } from '@/features/online-payment/charges'
import { countRejected, readBody, registerNotice, signatureRejection, type Noticed } from '@/features/online-payment/webhook'
import { notify } from '@/features/push/push'

export const maxDuration = 60

const reply = (status: number) => new NextResponse(null, { status, headers: { 'Cache-Control': 'no-store' } })

/** A falha deixa o aviso pendente: o agendador e as telas consultam de novo. */
async function consult(noticed: Noticed) {
  try {
    if (await reconcileNotice(noticed)) await notify({ establishmentId: noticed.establishment_id })
  } catch (error) {
    console.error('Aviso sem consulta', noticed.charge_id, safeMessage(error))
  }
}

/**
 * CT-02: chamada pelo Mercado Pago. A rota é pública: sem assinatura válida, nada é lido do corpo nem consultado.
 * A resposta não diz se a cobrança existe.
 */
export async function POST(request: NextRequest) {
  try {
    const dataId = request.nextUrl.searchParams.get('data.id')
    const rejection = signatureRejection({
      signature: request.headers.get('x-signature'), requestId: request.headers.get('x-request-id'), dataId,
    }, env().MP_WEBHOOK_SECRET ?? '')
    if (rejection !== null) {
      const flush = countRejected(rejection)
      if (flush) after(flush)
      return reply(401)
    }
    const text = await readBody(request)
    if (text === null) return reply(413)
    // Gravado antes do 200: daqui em diante o aviso não se perde.
    const noticed = await registerNotice(dataId, text)
    if (noticed) after(() => consult(noticed))
    return reply(200)
  } catch (error) {
    console.error('Aviso do Mercado Pago não registrado', safeMessage(error))
    return reply(500)
  }
}
