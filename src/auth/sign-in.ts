import 'server-only'
import type { SignInResult } from '@/features/auth/login'

export const toSignInResult = (error: { code?: string } | null): SignInResult =>
  !error ? 'ok' : error.code === 'invalid_credentials' ? 'invalid' : 'unavailable'
