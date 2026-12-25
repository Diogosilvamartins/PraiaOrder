// `middleware.ts` e não `proxy.ts`: o proxy em Node ainda é experimental no adaptador da Cloudflare.
import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { buildCsp } from './security-headers'

export async function middleware(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID())
  const csp = buildCsp(nonce, process.env.NODE_ENV === 'development')
  const next = () => {
    const headers = new Headers(request.headers)
    headers.set('x-nonce', nonce)
    headers.set('Content-Security-Policy', csp)
    return NextResponse.next({ request: { headers } })
  }
  let response = next()

  const supabase = createServerClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
    cookieOptions: { httpOnly: true, sameSite: 'lax', path: '/', secure: process.env.APP_URL?.startsWith('https://') ?? true },
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        list.forEach(({ name, value }) => request.cookies.set(name, value))
        response = next()
        list.forEach(({ name, value, options }) => response.cookies.set(name, value, options))
      },
    },
  })
  const { data } = await supabase.auth.getUser()

  if (!data.user && request.nextUrl.pathname !== '/entrar') {
    const login = new URL('/entrar', request.url)
    login.searchParams.set('next', request.nextUrl.pathname)
    response = NextResponse.redirect(login)
  }
  response.headers.set('Content-Security-Policy', csp)
  return response
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] }
