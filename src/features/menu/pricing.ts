/** Contas de custo e preço. Valores em centavos; o CMV é o custo dos insumos sobre o preço de venda. */
export type Unit = 'kg' | 'g' | 'l' | 'ml' | 'un'
export const UNITS: Record<Unit, string> = { kg: 'kg', g: 'g', l: 'L', ml: 'ml', un: 'un' }
export type Ingredient = { id: string; name: string; unit: Unit; cost_cents: number }
/** Uma linha do custo do prato: insumo cadastrado com quantidade, ou custo avulso com valor. */
export type CostLine = { ingredientId: string; quantity: number } | { name: string; cents: number }

export const DEFAULT_CMV = 30
const MAX_PRICE = 1_000_000

export const lineCents = (line: CostLine, ingredients: Ingredient[]) =>
  'cents' in line ? line.cents : line.quantity * (ingredients.find((i) => i.id === line.ingredientId)?.cost_cents ?? 0)

export const totalCost = (lines: CostLine[], ingredients: Ingredient[]) =>
  Math.round(lines.reduce((total, line) => total + lineCents(line, ingredients), 0))

/** Preço em que o custo fica exatamente no CMV desejado, arredondado para cima. Sem custo não há sugestão. */
export function suggestedPrice(cost: number, cmv: number): number | null {
  if (cost <= 0 || !(cmv >= 1 && cmv <= 100)) return null
  const price = Math.ceil(cost * 100 / cmv)
  return price <= MAX_PRICE ? price : null
}

export type Margin = { cmv: number; profit: number; margin: number; level: 'good' | 'warn' | 'bad' }

/** Sem custo ou sem preço não há o que calcular. */
export function marginOf(price: number | null, cost: number, target: number): Margin | null {
  if (!price || cost <= 0) return null
  const cmv = cost / price * 100
  return { cmv, profit: price - cost, margin: 100 - cmv, level: cmv >= 100 || cmv > target + 5 ? 'bad' : cmv > target ? 'warn' : 'good' }
}

/** "0,400" ou "2" em número, com até três casas. */
export function parseQuantity(text: string): number | null {
  const match = /^\s*(\d{1,6})(?:[.,](\d{1,3}))?\s*$/.exec(text)
  const value = match ? Number(`${match[1]}.${match[2] ?? 0}`) : 0
  return value > 0 && value <= 100_000 ? value : null
}

/** Custo por unidade em centavos, com fração: um grama pode custar R$ 0,0450. */
export function parseUnitCost(text: string): number | null {
  const match = /^\s*(\d{1,5})(?:[.,](\d{1,4}))?\s*$/.exec(text)
  return match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(4, '0')) / 100 : null
}

export const formatUnitCost = (cents: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 4 }).format(cents / 100)
export const inputUnitCost = (cents: number) =>
  new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4, useGrouping: false }).format(cents / 100)
export const formatQuantity = (value: number) => new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 }).format(value)
export const formatPercent = (value: number) => `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(value)}%`
