import { describe, expect, it } from 'vitest'
import { formatWhatsapp, parseBusinessPhone } from '@/features/customer/identity'
import { formatDocument, formatZip, parseDocument, parseZip } from '@/features/profile/document'

describe('dados do perfil', () => {
  it('confere os dígitos do CPF e do CNPJ, com letras também', () => {
    expect(parseDocument('529.982.247-25')).toBe('52998224725')
    expect(parseDocument('11.222.333/0001-81')).toBe('11222333000181')
    // Exemplo oficial da Receita para o CNPJ com letras.
    expect(parseDocument('12.abc.345/01de-35')).toBe('12ABC34501DE35')
    for (const text of ['529.982.247-26', '111.111.111-11', '11.222.333/0001-80', '12.ABC.345/01DE-36', '00.000.000/0000-00', '123']) {
      expect(parseDocument(text), text).toBeNull()
    }
    expect([formatDocument('52998224725'), formatDocument('12ABC34501DE35')]).toEqual(['529.982.247-25', '12.ABC.345/01DE-35'])
  })
  it('CEP e WhatsApp comercial, que pode ser fixo', () => {
    expect([parseZip('45600-000'), parseZip('4560')]).toEqual(['45600000', null])
    expect(formatZip('45600000')).toBe('45600-000')
    expect(['(73) 3231-0000', '+55 73 3231-0000', '73 99999-0000', '3231-0000'].map(parseBusinessPhone)).toEqual(['557332310000', '557332310000', '5573999990000', null])
    expect(formatWhatsapp('557332310000')).toBe('(73) 3231-0000')
  })
})
