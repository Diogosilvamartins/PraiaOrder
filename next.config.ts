import type { NextConfig } from 'next'
import { STATIC_HEADERS } from './src/security-headers'

const config: NextConfig = {
  poweredByHeader: false,
  headers: async () => [{ source: '/:path*', headers: STATIC_HEADERS }],
  // Cozinha e Bar viraram áreas de Pedidos, e Equipe virou Usuários; aparelhos com a tela antiga aberta continuam funcionando.
  redirects: async () => [
    { source: '/e/:id/:area(cozinha|bar)', destination: '/e/:id/pedidos', permanent: false },
    { source: '/e/:id/equipe', destination: '/e/:id/usuarios', permanent: false },
  ],
}
export default config
