import type { StaffOrder } from './list'

export const line = (item: StaffOrder['items'][number]) =>
  `${item.quantity}x ${item.product_name}${item.options.length ? ` (${item.options.map((o) => o.name).join(', ')})` : ''}`
