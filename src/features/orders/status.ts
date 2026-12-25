export const STATUS_LABELS: Record<string, string> = {
  pending: 'Aguardando confirmação', approved: 'Confirmado', preparing: 'Em preparo',
  ready: 'Pronto', delivered: 'Entregue', cancelled: 'Cancelado',
}

export const STATUS_TONES: Record<string, 'neutral' | 'good' | 'warn'> = {
  pending: 'warn', approved: 'neutral', preparing: 'neutral', ready: 'good', delivered: 'good', cancelled: 'warn',
}
