import { describe, expect, it } from 'vitest'
import { formatUnitCost, inputUnitCost, marginOf, parseQuantity, parseUnitCost, suggestedPrice, totalCost, type Ingredient } from '@/features/menu/pricing'
import { parseCash, parsePrice } from '@/features/money'
import { billsFor, serviceOn } from '@/features/pdv/math'

const fish: Ingredient = { id: 'a', name: 'Peixe', unit: 'kg', cost_cents: 4000 }
const salt: Ingredient = { id: 'b', name: 'Sal', unit: 'g', cost_cents: 0.45 }

describe('custos e preço', () => {
  it('soma insumo pela quantidade e custo avulso, e arredonda só no fim', () => {
    expect(totalCost([{ ingredientId: 'a', quantity: 0.4 }, { name: 'Embalagem', cents: 150 }], [fish])).toBe(1750)
    expect(totalCost([{ ingredientId: 'b', quantity: 1 }, { ingredientId: 'b', quantity: 1 }], [salt])).toBe(1)
    expect(totalCost([], [])).toBe(0)
  })
  it('sugere o preço em que o CMV não passa da meta', () => {
    expect(suggestedPrice(1200, 30)).toBe(4000)
    expect(suggestedPrice(1000, 30)).toBe(3334)
    expect(marginOf(3334, 1000, 30)!.level).toBe('good')
    for (const [cost, cmv] of [[0, 30], [100, 0], [100, 101], [100, NaN], [1_000_000, 1]]) expect(suggestedPrice(cost, cmv)).toBeNull()
  })
  it('verde na meta, amarelo até 5 pontos acima, vermelho depois', () => {
    expect([30, 31, 35, 36, 100].map((cost) => marginOf(100, cost, 30)!.level)).toEqual(['good', 'warn', 'warn', 'bad', 'bad'])
    expect(marginOf(100, 100, 100)!.level).toBe('bad')
    expect(marginOf(4000, 1200, 30)).toMatchObject({ cmv: 30, profit: 2800, margin: 70 })
    expect(marginOf(100, 0, 30)).toBeNull()
    expect(marginOf(null, 100, 30)).toBeNull()
  })
  it('lê quantidade e custo da unidade como a pessoa digita', () => {
    expect(['0,400', '2', '1.5', '0', '-1', 'x', '0,0001'].map(parseQuantity)).toEqual([0.4, 2, 1.5, null, null, null, null])
    expect(['32,00', '0,0045', '9', 'x'].map(parseUnitCost)).toEqual([3200, 0.45, 900, null])
    expect(inputUnitCost(0.45)).toBe('0,0045')
    expect(parseUnitCost(inputUnitCost(123_450))).toBe(123_450)
    expect(formatUnitCost(0.45)).toContain('0,0045')
  })
})

describe('contas do PDV', () => {
  it('taxa arredondada como no banco e notas prontas para o troco', () => {
    expect(serviceOn(4005, 10)).toBe(401)
    expect(billsFor(4200)).toEqual([4200, 5000, 6000, 10_000])
    expect(billsFor(5000)).toEqual([5000, 6000, 10_000])
  })
  it('o caixa aceita mais que o preço de um produto', () => {
    expect(parsePrice('10000,01')).toBeNull()
    expect(parseCash('25000,50')).toBe(2_500_050)
    expect(parseCash('100000,01')).toBeNull()
  })
})
