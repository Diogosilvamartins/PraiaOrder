/** O carrinho vive no aparelho: sobrevive a recarregar a página e a ficar sem sinal. */
export type Line = { id: string; productId: string; optionIds: string[]; quantity: number; doneness?: string }
export type Cart = { lines: Line[]; note: string; /** Definidas enquanto há um envio sem resposta. */ sendKey: string | null; sentBy: string | null }

export const EMPTY: Cart = { lines: [], note: '', sendKey: null, sentBy: null }
const key = (spotId: string) => `praia:carrinho:${spotId}`

export function loadCart(spotId: string): Cart {
  try {
    const saved = JSON.parse(localStorage.getItem(key(spotId)) ?? 'null') as Cart | null
    return saved && Array.isArray(saved.lines) ? saved : EMPTY
  } catch {
    return EMPTY
  }
}

export function saveCart(spotId: string, cart: Cart) {
  try {
    localStorage.setItem(key(spotId), JSON.stringify(cart))
  } catch {
    // Armazenamento cheio ou bloqueado: o carrinho continua só na memória.
  }
}

export const MAX_LINES = 30

/** Junta com uma linha igual (mesmos adicionais e mesmo ponto) ou cria outra. null com o carrinho cheio. */
export function addLine(lines: Line[], { productId, optionIds, doneness }: Pick<Line, 'productId' | 'optionIds' | 'doneness'>): Line[] | null {
  const same = lines.find((l) => l.productId === productId && l.doneness === doneness && [...l.optionIds].sort().join() === [...optionIds].sort().join())
  if (same) return setQuantity(lines, same.id, same.quantity + 1)
  if (lines.length >= MAX_LINES) return null
  return [...lines, { id: crypto.randomUUID(), productId, optionIds, doneness, quantity: 1 }]
}

export const setQuantity = (lines: Line[], id: string, quantity: number): Line[] =>
  quantity < 1 ? lines.filter((l) => l.id !== id) : lines.map((l) => (l.id === id ? { ...l, quantity: Math.min(20, quantity) } : l))

/** Tira um da última linha deste item, sem precisar ir até o carrinho. */
export function removeOne(lines: Line[], productId: string): Line[] {
  const last = lines.findLast((l) => l.productId === productId)
  return last ? setQuantity(lines, last.id, last.quantity - 1) : lines
}

/** Na bebida, observações prontas. Na comida, a única escolha pronta é o ponto da carne. */
export const DRINK_NOTES = ['Sem gelo', 'Sem açúcar', 'Gelo', 'Limão']
/** Marcar uma desmarca a outra. */
const OPPOSITE: Record<string, string> = { 'Sem gelo': 'Gelo', Gelo: 'Sem gelo' }

export function toggleNote(note: string, text: string): string {
  const parts = note.split(', ').filter(Boolean)
  return (parts.includes(text) ? parts.filter((p) => p !== text) : [...parts.filter((p) => p !== OPPOSITE[text]), text]).join(', ').slice(0, 200)
}
/** Tirou a última bebida, sai também o "Sem gelo". O que a pessoa escreveu fica. */
export const withoutDrinkNotes = (note: string) => note.split(', ').filter((part) => !DRINK_NOTES.includes(part)).join(', ')
