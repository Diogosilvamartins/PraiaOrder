import { describe, expect, it } from 'vitest'
import { safeNext } from '@/auth/redirect'
import { parsePassword, parseUsername, usernameToEmail } from '@/auth/username'

describe('safeNext', () => {
  it.each(['//evil.com', 'https://evil.com', '/\\evil.com', '/\t/evil.com', 'evil', '', null])('recusa %j', (v) => {
    expect(safeNext(v)).toBe('/')
  })
  it('mantém caminho interno', () => {
    expect(safeNext('/e/1/equipe?x=1')).toBe('/e/1/equipe?x=1')
  })
})

describe('usuário e senha', () => {
  it('normaliza maiúsculas e espaços', () => {
    expect(parseUsername('  Joao.Praia ')).toBe('joao.praia')
  })
  it.each(['ab', 'a b c', 'x@y.com', 'joão', 'a'.repeat(31), ''])('recusa o usuário %j', (v) => {
    expect(parseUsername(v)).toBeNull()
  })
  it('exige senha de 10 a 72 bytes', () => {
    expect(parsePassword('123456789')).toBeNull()
    expect(parsePassword('1234567890')).toBe('1234567890')
    expect(parsePassword('é'.repeat(37))).toBeNull()
  })
  it('gera o e-mail interno', () => {
    expect(usernameToEmail('joao')).toBe('joao@login.praiaorder.internal')
  })
})
