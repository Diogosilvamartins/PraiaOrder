/** Igual ao banco: taxa arredondada sobre o subtotal. */
export const serviceOn = (subtotal: number, percent: number) => Math.round(subtotal * percent / 100)

/** Valores prontos para "quanto a pessoa deu": o certo e as próximas notas. Menos digitação na fila. */
export function billsFor(total: number): number[] {
  const next = [1_000, 2_000, 5_000, 10_000].map((bill) => Math.ceil(total / bill) * bill)
  return [...new Set([total, ...next])].sort((a, b) => a - b).slice(0, 4)
}
