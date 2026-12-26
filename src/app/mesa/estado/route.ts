import { after, NextResponse } from 'next/server'
import { currentHash, customerFeed } from '@/features/customer/session'
import { reconcile } from '@/features/online-payment/charges'
import { notify } from '@/features/push/push'

export async function GET() {
  const hash = await currentHash()
  // Depois de responder: o Mercado Pago lento não atrasa a tela, e a novidade vai na próxima consulta.
  if (hash) after(() => reconcile({ hash }).then(() => notify({ hash })))
  // Sessão encerrada também é resposta: a tela se atualiza e pede o QR de novo.
  return NextResponse.json(await customerFeed() ?? { calling: false, rev: 'fim' }, { headers: { 'Cache-Control': 'no-store' } })
}
