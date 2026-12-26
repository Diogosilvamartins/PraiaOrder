/** Um toque em vez de digitar o motivo. */
export const CANCEL_REASONS = { mistake: 'Pedi errado', late: 'Está demorando', gave_up: 'Desisti' } as const
export type CancelReason = keyof typeof CANCEL_REASONS
/** O pedido de cancelamento, como o cliente vê. */
export type CancelStatus = 'waiting' | 'approved' | 'refused'
