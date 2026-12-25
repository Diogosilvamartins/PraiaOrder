type Item = { name: string; quantity: number; options: string[]; doneness?: string | null }

/** "2x Picanha (Ao ponto, Queijo)" */
export const line = ({ name, quantity, options, doneness }: Item) => {
  const extras = [...(doneness ? [doneness] : []), ...options]
  return `${quantity}x ${name}${extras.length ? ` (${extras.join(', ')})` : ''}`
}
