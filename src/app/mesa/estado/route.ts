import { NextResponse } from 'next/server'
import { customerFeed } from '@/features/customer/session'

export async function GET() {
  // Sessão encerrada também é resposta: a tela se atualiza e pede o QR de novo.
  return NextResponse.json(await customerFeed() ?? { calling: false, rev: 'fim' }, { headers: { 'Cache-Control': 'no-store' } })
}
