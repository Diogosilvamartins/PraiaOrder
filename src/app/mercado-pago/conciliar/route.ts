import { createHash, timingSafeEqual } from 'node:crypto'
import { after, NextResponse, type NextRequest } from 'next/server'
import { env } from '@/env'
import { safeMessage } from '@/features/online-payment/charges'
import { everyMinutes, runSchedule } from '@/features/online-payment/schedule'
import { notify } from '@/features/push/push'

export const maxDuration = 60

const headers = { 'Cache-Control': 'no-store' }
const digest = (value: string) => createHash('sha256').update(value).digest()

/** A rota é pública na internet: só o segredo protege. A comparação leva o mesmo tempo, certo ou errado. */
function allowed(given: string | null) {
  const secret = env().CRON_SECRET
  return !!secret && !!given && timingSafeEqual(digest(given), digest(`Bearer ${secret}`))
}

/** CT-01: chamada pelo agendador, qualquer que seja ele. A resposta só leva contagens. */
async function handle(request: NextRequest) {
  try {
    // Antes de qualquer acesso ao banco.
    if (!allowed(request.headers.get('authorization'))) return new NextResponse(null, { status: 401, headers })
    const { establishments, ...counts } = await runSchedule(
      request.headers.get('ce-id')?.slice(0, 200) || null, everyMinutes(env().RECONCILE_EVERY_MINUTES))
    if (establishments.length) after(() => Promise.all(establishments.map((establishmentId) => notify({ establishmentId }))))
    return NextResponse.json(counts, { headers })
  } catch (error) {
    console.error('Conciliação agendada falhou', safeMessage(error))
    return new NextResponse(null, { status: 500, headers })
  }
}

export const GET = handle
export const POST = handle
