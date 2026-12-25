import { describe, expect, it } from 'vitest'
import { inputPrice, parsePrice } from '@/features/money'

describe('preço digitado', () => {
  it('aceita vírgula ou ponto e vira centavos', () => {
    expect(['12,50', '12.5', ' 8 ', '0,05'].map(parsePrice)).toEqual([1250, 1250, 800, 5])
  })
  it('recusa negativo, texto, milhar ambíguo e valor absurdo', () => {
    for (const bad of ['', '-1', 'abc', '1.000,00', '1,999', '10000,01', '1e3']) expect(parsePrice(bad)).toBeNull()
  })
  it('volta para o formulário como foi digitado', () => {
    expect(parsePrice(inputPrice(1250))).toBe(1250)
  })
})
