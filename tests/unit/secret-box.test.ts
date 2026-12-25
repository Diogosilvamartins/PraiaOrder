import { beforeAll, expect, it } from 'vitest'
import { open, seal } from '@/features/online-payment/secret-box'

beforeAll(() => {
  Object.assign(process.env, {
    DATABASE_URL: 'postgresql://a:b@localhost/x', AUTH_DATABASE_URL: 'postgresql://c:d@localhost/x',
    BETTER_AUTH_SECRET: 'x'.repeat(32), APP_URL: 'http://localhost:3000',
  })
})

it('abre só para o mesmo dono e recusa texto alterado', () => {
  const sealed = seal('APP_USR-segredo', 'lugar-a')
  expect(sealed).not.toContain('segredo')
  expect(seal('APP_USR-segredo', 'lugar-a')).not.toBe(sealed)
  expect(open(sealed, 'lugar-a')).toBe('APP_USR-segredo')
  expect(() => open(sealed, 'lugar-b')).toThrow()
  const raw = Buffer.from(sealed, 'base64url')
  raw[raw.length - 1] ^= 1
  expect(() => open(raw.toString('base64url'), 'lugar-a')).toThrow()
})
