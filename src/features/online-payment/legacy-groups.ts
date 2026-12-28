// Os grupos de `private.legacy_inventory`, com os nomes que a tela e o script mostram.
// Sem import de alias nem `server-only`: o script roda direto no Node.

export const LEGACY_GROUPS = {
  open_tab: 'Não resolvidas, comanda aberta',
  closed_tab: 'Não resolvidas, comanda fechada',
  other_account: 'Não resolvidas, conta não conectada',
  ended_searched: 'Encerradas sem número, em verificação',
  ended_inventory: 'Encerradas sem número, só para conferência',
  over_total: 'Comandas pagas acima do total',
} as const

export type LegacyGroup = keyof typeof LEGACY_GROUPS
/** `cents` de `over_total` é o excesso; nos outros, o valor das cobranças. */
export type LegacyLine = { grp: LegacyGroup; quantity: number; cents: number }
