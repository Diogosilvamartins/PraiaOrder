import { describe, expect, it } from 'vitest'
import { addLine, removeOne, toggleNote, withoutDrinkNotes, type Line } from '@/app/mesa/cart'
import { agoLabel, distanceLabel, meters, routeUrl } from '@/features/delivery/geo'
import { addressLine, NO_ADDRESS } from '@/features/delivery/saved-address'
import { stageOf } from '@/features/delivery/types'
import { canStep, type BoardOrder, type Ticket } from '@/features/orders/board'

describe('delivery', () => {
  it('mede a distância e escreve em metros ou quilômetros', () => {
    const a = { lat: -14.277, lng: -38.996 }
    expect(meters(a, a)).toBe(0)
    // Um centésimo de grau de latitude tem uns 1.112 metros.
    expect(meters(a, { ...a, lat: a.lat + 0.01 })).toBe(1112)
    expect([3, 348, 1112].map(distanceLabel)).toEqual(['10 m', '350 m', '1,1 km'])
  })
  it('diz há quanto tempo a posição chegou', () => {
    expect([0, 59, 60, 150, 4000].map(agoLabel)).toEqual(['agora', 'agora', 'há 1 minuto', 'há 2 minutos', 'há mais de 1 hora'])
  })
  it('a rota vai para o ponto ou, sem ele, para o endereço, com os caracteres protegidos', () => {
    expect(routeUrl({ lat: -14, lng: -39 }, 'x')).toMatch(/destination=-14%2C-39$/)
    expect(routeUrl(null, 'Rua A & B, 12')).toMatch(/destination=Rua%20A%20%26%20B%2C%2012$/)
  })
  it('o endereço só é enviado quando foi digitado', () => {
    const typed = { ...NO_ADDRESS, mode: 'typed' as const, street: 'Rua do Porto', number: '12', district: 'Centro', city: 'Itacaré, BA', zip: '45530-000' }
    expect(addressLine(typed)).toBe('Rua do Porto, 12, Centro, Itacaré, BA. CEP 45530-000')
    expect(addressLine({ ...typed, mode: 'here' })).toBe('')
  })
  it('a etapa do cliente segue o pedido e a entrega', () => {
    expect([['pending', 'waiting'], ['preparing', 'waiting'], ['ready', 'waiting'], ['ready', 'out'], ['delivered', 'done']]
      .map(([status, delivery]) => stageOf({ status, delivery } as Parameters<typeof stageOf>[0]))).toEqual([0, 1, 2, 3, 4])
  })
  it('no quadro, o pedido pronto de delivery não anda para a frente; com o entregador, nem volta', () => {
    const ticket = (status: 'waiting' | 'out') => ({ step: 'ready', station: 'kitchen', order: { items: [{ station: 'kitchen' }], delivery: { status } } as unknown as BoardOrder }) as Ticket
    expect(canStep('owner', ticket('waiting'), true)).toBe(false)
    expect(canStep('kitchen', ticket('waiting'), false)).toBe(true)
    expect(canStep('owner', ticket('out'), false)).toBe(false)
  })
})

describe('carrinho', () => {
  const add = (lines: Line[], productId: string, optionIds: string[] = [], doneness?: string) => addLine(lines, { productId, optionIds, doneness })!
  it('junta iguais, separa por adicional e ponto, e tira do último', () => {
    let lines = add(add([], 'a', ['1', '2']), 'a', ['2', '1'])
    expect(lines.map((l) => l.quantity)).toEqual([2])
    lines = add(add(lines, 'a'), 'a', [], 'Ao ponto')
    expect(lines).toHaveLength(3)
    expect(removeOne(lines, 'a')).toHaveLength(2)
    expect(removeOne(lines, 'b')).toEqual(lines)
  })
  it('para em 30 linhas', () => {
    const lines = Array.from({ length: 30 }, (_, i) => i).reduce<Line[]>((all, i) => add(all, `p${i}`), [])
    expect(addLine(lines, { productId: 'outro', optionIds: [] })).toBeNull()
  })
  it('observação de bebida: opostos se trocam, e o texto da pessoa fica', () => {
    expect(toggleNote('Sem gelo, sem pressa', 'Gelo')).toBe('sem pressa, Gelo')
    expect(withoutDrinkNotes('Limão, sem pressa')).toBe('sem pressa')
  })
})
