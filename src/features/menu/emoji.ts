/** Para escolher com um toque. O primeiro é nenhum. */
export const EMOJI = ['', '🍴', '🍤', '🐟', '🦀', '🦞', '🐙', '🍟', '🥟', '🍗', '🥩', '🍖', '🍔', '🌭', '🍕', '🌮', '🥪', '🥗', '🍝', '🍚', '🍲', '🧀',
  '🍰', '🍨', '🍫', '🍉', '🍍', '🥥', '🥤', '🧃', '💧', '☕', '🍹', '🍸', '🍺', '🍷', '🥃', '🧊', '🧒', '⭐'] as const

export const isEmoji = (text: string): boolean => (EMOJI as readonly string[]).includes(text)
