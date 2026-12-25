import type { NextRequest } from 'next/server'

/** POST só vale se veio da própria página, em JSON. Um formulário de outro site não passa. */
export function isOwnJson(request: NextRequest) {
  const origin = request.headers.get('origin')
  return origin !== null && URL.canParse(origin) && new URL(origin).host === request.headers.get('host')
    && !!request.headers.get('content-type')?.startsWith('application/json')
}
