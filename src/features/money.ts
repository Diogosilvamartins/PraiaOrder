/** "12,50", "12.50" ou "12" em centavos. Qualquer outra coisa, ou acima de R$ 10.000, é null. */
export function parsePrice(text: string): number | null {
  const match = /^\s*(\d{1,5})(?:[.,](\d{1,2}))?\s*$/.exec(text)
  if (!match) return null
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  return cents <= 1_000_000 ? cents : null
}

export const formatPrice = (cents: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100)

export const inputPrice = (cents: number) => (cents / 100).toFixed(2).replace('.', ',')

/** Atributos de um campo de preço, para o navegador avisar antes de enviar. */
export const PRICE_INPUT = { inputMode: 'decimal', pattern: '\\s*\\d{1,5}([.,]\\d{1,2})?\\s*', title: 'Digite como 12,50.' } as const
