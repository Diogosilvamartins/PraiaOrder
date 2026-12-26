export type Report = {
  orders: number
  days: { day: string; orders: number; revenue: number; cost: number }[]
  categories: { name: string; revenue: number; cost: number }[]
  products: ProductRow[]
  payments: { method: string; cents: number }[]
  commissionPercent: number
  waiters: { name: string | null; orders: number; cents: number; expected: number; received: number; commission: number }[]
}
/** `complete`: todo o vendido tinha custo lançado. Sem isso o lucro parece maior do que é. */
export type ProductRow = { id: string | null; name: string; quantity: number; revenue: number; cost: number; complete: boolean; target: number | null }
