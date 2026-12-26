import type { Ingredient } from '@/features/menu/pricing'

export type Move = { kind: 'purchase' | 'loss' | 'count' | 'sale' | 'return'; quantity: number; time: string; order: number | null; by: string | null }
/** `stock` nulo: não controlado. Só passa a ter baixa e aviso depois da primeira entrada ou contagem. */
export type StockItem = Ingredient & { stock: number | null; min: number; expires: string | null; used: boolean; moves: Move[] }

/** Atingiu o mínimo, ou acabou. */
export const isLow = ({ stock, min }: Pick<StockItem, 'stock' | 'min'>) => stock !== null && stock <= min
export const isExpired = ({ expires }: Pick<StockItem, 'expires'>, today: string) => expires !== null && expires < today

/** "5" ou "0,250": quantidade de insumo com até três casas. Zero vale, para uma contagem. */
export function parseAmount(text: string): number | null {
  const match = /^\s*(\d{1,6})(?:[.,](\d{1,3}))?\s*$/.exec(text)
  return match ? Number(`${match[1]}.${match[2] ?? 0}`) : null
}
export const AMOUNT_INPUT = { inputMode: 'decimal', pattern: '\\s*\\d{1,6}([.,]\\d{1,3})?\\s*', title: 'Digite como 2,500.' } as const

/** Custo de uma unidade a partir do total pago, em centavos com duas casas. */
export function unitCost(totalCents: number | null, amount: number | null): number | null {
  return totalCents === null || !amount ? null : Math.round(totalCents / amount * 100) / 100
}
