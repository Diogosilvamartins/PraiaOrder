import type { NextConfig } from 'next'
import { STATIC_HEADERS } from './src/security-headers'

const config: NextConfig = {
  poweredByHeader: false,
  headers: async () => [{ source: '/:path*', headers: STATIC_HEADERS }],
}
export default config
