import { getSessionCookie } from 'better-auth/cookies'
import { NextResponse, type NextRequest } from 'next/server'
import { buildCsp } from './security-headers'

/** Aplica a CSP e manda quem não tem cookie para o login. A sessão é conferida por `requireUser()`. */
export function middleware(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID())
  const csp = buildCsp(nonce, process.env.NODE_ENV === 'development')
  const headers = new Headers(request.headers)
  headers.set('x-nonce', nonce)
  headers.set('Content-Security-Policy', csp)
  // Sempre sobrescrito aqui; `requireUser` usa para voltar à mesma página depois do login.
  headers.set('x-path', request.nextUrl.pathname)
  let response = NextResponse.next({ request: { headers } })

  // O nome precisa ser o mesmo de COOKIE_PREFIX em auth/server.ts, que não roda no middleware.
  if (!getSessionCookie(request, { cookiePrefix: 'praia' }) && request.nextUrl.pathname !== '/entrar') {
    const login = new URL('/entrar', request.url)
    login.searchParams.set('next', request.nextUrl.pathname)
    response = NextResponse.redirect(login)
  }
  response.headers.set('Content-Security-Policy', csp)
  return response
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] }
