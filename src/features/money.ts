function parse(text: string, max: number): number | null {
  const match = /^\s*(\d{1,6})(?:[.,](\d{1,2}))?\s*$/.exec(text)
  if (!match) return null
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  return cents <= max ? cents : null
}

/** "12,50", "12.50" ou "12" em centavos. Qualquer outra coisa, ou acima de R$ 10.000, é null. */
export const parsePrice = (text: string) => parse(text, 1_000_000)
/** O caixa do dia pode passar do teto de um produto: até R$ 100.000. */
export const parseCash = (text: string) => parse(text, 10_000_000)

export const formatPrice = (cents: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100)

export const inputPrice = (cents: number) => (cents / 100).toFixed(2).replace('.', ',')

/** Atributos de um campo de preço, para o navegador avisar antes de enviar. */
export const PRICE_INPUT = { inputMode: 'decimal', pattern: '\\s*\\d{1,5}([.,]\\d{1,2})?\\s*', title: 'Digite como 12,50.' } as const
export const CASH_INPUT = { ...PRICE_INPUT, pattern: '\\s*\\d{1,6}([.,]\\d{1,2})?\\s*' } as const
