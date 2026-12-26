import { NextResponse, type NextRequest } from 'next/server'
import { addressOfZip, isCode } from '@/features/delivery/delivery'
import { parseZip } from '@/features/profile/document'
import { isOwnJson } from '@/features/same-origin'

/** Passa pelo servidor para o ViaCEP não receber o endereço de rede do cliente, e para a CSP seguir fechada. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  if (!isOwnJson(request) || !isCode((await params).code)) return new NextResponse(null, { status: 403 })
  const text = await request.text()
  let zip: string | null = null
  if (text.length <= 100) try { zip = parseZip(String((JSON.parse(text) as { zip?: unknown }).zip)) } catch { /* sem CEP */ }
  return NextResponse.json({ address: zip ? await addressOfZip(zip) : null }, { headers: { 'Cache-Control': 'no-store' } })
}
