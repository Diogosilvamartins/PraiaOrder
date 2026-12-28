export type Report = {
  orders: number
  days: { day: string; orders: number; revenue: number; cost: number }[]
  categories: { name: string; revenue: number; cost: number }[]
  products: ProductRow[]
  payments: { method: string; cents: number }[]
  commissionPercent: number
  waiters: { name: string | null; orders: number; cents: number; expected: number; received: number; commission: number }[]
  money: MoneyReport
}
/** Centavos, menos `returnedToCheck` e `disputedToCheck.unknown`, que contam cobranças sem valor confirmado. */
export type MoneyReport = {
  gross: number
  returned: number
  returnedToCheck: number
  net: number
  disputed: number
  disputedToCheck: { cents: number; unknown: number }
  excess: number
  destined: number
  pending: number
  loss: number
  courtesy: number
  recoveredLoss: number
  recoveredCourtesy: number
  lossNet: number
  courtesyNet: number
}
/** `complete`: todo o vendido tinha custo lançado. Sem isso o lucro parece maior do que é. */
export type ProductRow = { id: string | null; name: string; quantity: number; revenue: number; cost: number; complete: boolean; target: number | null }
