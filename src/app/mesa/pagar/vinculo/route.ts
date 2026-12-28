import { NextResponse, type NextRequest } from 'next/server'
import { currentHash } from '@/features/customer/session'
import { safeMessage } from '@/features/online-payment/charges'
import { linkDevice } from '@/features/online-payment/link'
import { isOwnJson } from '@/features/same-origin'

/** O código vai e volta só no corpo, nunca no endereço, e não entra em log. */
export async function POST(request: NextRequest) {
  if (!isOwnJson(request)) return new NextResponse(null, { status: 403 })
  const text = await request.text()
  let body: unknown = null
  if (text.length <= 1_000) try { body = JSON.parse(text) } catch { /* cai em 'invalid' */ }
  const hash = await currentHash()
  try {
    return NextResponse.json(hash ? await linkDevice(hash, body) : { result: 'session' }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    // O erro do banco repete os parâmetros da consulta: só o código dele vai para o log.
    console.error('Código de vínculo falhou', safeMessage(error))
    return new NextResponse(null, { status: 500 })
  }
}
