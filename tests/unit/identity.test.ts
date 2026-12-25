import { describe, expect, it } from 'vitest'
import { formatWhatsapp, parseWhatsapp } from '@/features/customer/identity'
import { identityInput } from '@/features/customer/identity-input'

describe('nome e WhatsApp', () => {
  it('aceita o celular do jeito que a pessoa ou o preenchimento automático escreve', () => {
    for (const text of ['(73) 99999-0000', '73999990000', '073 99999 0000', '+55 73 99999-0000', '5573999990000']) {
      expect(parseWhatsapp(text), text).toBe('5573999990000')
    }
    expect(parseWhatsapp('+351 912 345 678')).toBe('351912345678')
  })
  it('recusa número sem DDD, fixo, curto ou longo demais', () => {
    for (const text of ['', '99999-0000', '(73) 3333-0000', '+55 73 9999', '+123', '739999900001']) expect(parseWhatsapp(text), text).toBeNull()
  })
  it('exige um nome com letras', () => {
    const ok = (name: string) => identityInput.safeParse({ name, whatsapp: '73999990000' }).success
    expect([ok('Ana'), ok(' José da Silva '), ok('A'), ok('123'), ok('   '), ok('x'.repeat(61))]).toEqual([true, true, false, false, false, false])
  })
  it('mostra o número brasileiro com DDD', () => {
    expect([formatWhatsapp('5573999990000'), formatWhatsapp('351912345678')]).toEqual(['(73) 99999-0000', '+351912345678'])
  })
})
