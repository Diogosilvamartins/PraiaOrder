import { describe, expect, it } from 'vitest'
import { safeNext } from '@/auth/redirect'
import { parsePassword, parseUsername, usernameToEmail } from '@/auth/username'

describe('safeNext', () => {
  it.each(['//evil.com', 'https://evil.com', '/\\evil.com', '/\t/evil.com', 'evil', '', null])('recusa %j', (v) => {
    expect(safeNext(v)).toBe('/')
  })
  it('mantém caminho interno', () => {
    expect(safeNext('/e/1/usuarios?x=1')).toBe('/e/1/usuarios?x=1')
  })
})

describe('usuário e senha', () => {
  it('normaliza maiúsculas e espaços', () => {
    expect(parseUsername('  Joao.Praia ')).toBe('joao.praia')
  })
  it.each(['ab', 'a b c', 'x@y.com', 'joão', 'a'.repeat(31), ''])('recusa o usuário %j', (v) => {
    expect(parseUsername(v)).toBeNull()
  })
  it('exige senha de 10 a 72 bytes, fora das óbvias', () => {
    expect(parsePassword('mar-calmo')).toBeNull()
    for (const obvia of ['1234567890', 'aaaaaaaaaaaa', 'Password123', 'senha123456']) expect(parsePassword(obvia)).toBeNull()
    expect(parsePassword('mar-calmo-azul')).toBe('mar-calmo-azul')
    expect(parsePassword('joao.praia2026', 'joao.praia')).toBeNull()
    expect(parsePassword('é'.repeat(37))).toBeNull()
  })
  it('gera o e-mail interno', () => {
    expect(usernameToEmail('joao')).toBe('joao@login.praiaorder.internal')
  })
})
