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
