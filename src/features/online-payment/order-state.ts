export type ChargeState = 'waiting_pix' | 'in_review' | 'uncertain' | 'approved' | 'refused' | 'cancelled' | 'expired'
  | 'refunded' | 'partially_refunded' | 'disputed' | 'dispute_closed'
export type ChargeKind = 'pix' | 'card'

// `waiting`: o que o pagador ainda precisa fazer. No Pix é pagar; no cartão é análise.
const pairs = new Map<string, ChargeState | 'waiting'>([
  ['processing/in_process', 'in_review'],
  ['action_required/waiting_payment', 'waiting'],
  ['action_required/waiting_transfer', 'waiting'],
  ['action_required/waiting_capture', 'in_review'],
  ['action_required/waiting_retry', 'in_review'],
  ['processed/accredited', 'approved'],
  ['processed/partially_refunded', 'partially_refunded'],
  ['failed/failed', 'refused'],
  ['failed/expired', 'expired'],
  ['canceled/canceled', 'cancelled'],
  ['canceled/canceled_transaction', 'cancelled'],
  ['canceled/expired', 'expired'],
  ['charged_back/in_process', 'disputed'],
  ['charged_back/settled', 'dispute_closed'],
  ['charged_back/reimbursed', 'dispute_closed'],
])

/** Único mapa de `status` e `status_detail` do Mercado Pago. Par fora da tabela não prova nada: é incerto. */
export function chargeState(status: string, detail: string | undefined, kind: ChargeKind): ChargeState {
  if (status === 'refunded') return 'refunded'
  const state = pairs.get(`${status}/${detail}`) ?? 'uncertain'
  if (state !== 'waiting') return state
  return kind === 'pix' ? 'waiting_pix' : 'in_review'
}
