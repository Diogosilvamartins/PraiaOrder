import { getSessionCookie } from 'better-auth/cookies'
import { NextResponse, type NextRequest } from 'next/server'
import { buildCsp } from './security-headers'

// O cliente não tem conta: o QR, a mesa, a fila e o delivery têm a própria sessão, conferida no banco.
const isPublic = (path: string) => path === '/entrar' || path === '/privacidade' || path === '/sw.js' || path === '/offline.html' || path === '/offline.js' || path === '/manifest.webmanifest' || path.startsWith('/icons/') || path === '/mesa' || path === '/mesa/pedido' || path === '/mesa/estado' || path === '/mesa/garcom' || path === '/mesa/conta' || path === '/mesa/cliente' || path === '/mesa/pagar' || path === '/mesa/pagar/vinculo' || path === '/mesa/cancelar' || path === '/mesa/sair' || path.startsWith('/q/')
  // O agendador não tem cookie: a rota confere o segredo dele antes de qualquer outra coisa.
  || path === '/mercado-pago/conciliar'
  // Os avisos do Mercado Pago também não: a rota confere a assinatura antes de ler o corpo.
  || path === '/mercado-pago/avisos'
  || path.startsWith('/espera/') || path.startsWith('/delivery/') || path.startsWith('/loja/') || path.startsWith('/imagem/')

/** Aplica a CSP e manda quem não tem cookie para o login. A sessão é conferida por `requireUser()`. */
export function middleware(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID())
  const path = request.nextUrl.pathname
  // A tela de sem internet é um arquivo parado: não há nonce, então o script dela entra por `'self'`.
  const csp = path === '/offline.html'
    ? "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'"
    : buildCsp(nonce, process.env.NODE_ENV === 'development', path === '/mesa' || path.startsWith('/delivery/')
      || /^\/e\/[^/]+\/pdv\/checkout\/[^/]+$/.test(path))
  const headers = new Headers(request.headers)
  headers.set('x-nonce', nonce)
  headers.set('Content-Security-Policy', csp)
  // Sempre sobrescrito aqui; `requireUser` usa para voltar à mesma página depois do login.
  headers.set('x-path', request.nextUrl.pathname)
  let response = NextResponse.next({ request: { headers } })

  // O nome precisa ser o mesmo de COOKIE_PREFIX em auth/server.ts, que não roda no middleware.
  if (!isPublic(request.nextUrl.pathname) && !getSessionCookie(request, { cookiePrefix: 'praia' })) {
    const login = new URL('/entrar', request.url)
    login.searchParams.set('next', request.nextUrl.pathname)
    response = NextResponse.redirect(login)
  }
  response.headers.set('Content-Security-Policy', csp)
  return response
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] }
