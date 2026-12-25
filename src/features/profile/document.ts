const weigh = (values: number[], weights: number[]) => {
  const rest = weights.reduce((sum, weight, i) => sum + weight * values[i], 0) % 11
  return rest < 2 ? 0 : 11 - rest
}

/**
 * CPF ou CNPJ sem pontuação, com os dígitos verificadores conferidos; null se não vale.
 * O CNPJ pode ter letras desde julho de 2026: cada caractere vale o código ASCII menos 48.
 */
export function parseDocument(text: string): string | null {
  const code = text.toUpperCase().replace(/[^0-9A-Z]/g, '')
  if (/^(.)\1*$/.test(code)) return null
  const values = [...code].map((c) => c.charCodeAt(0) - 48)
  const valid = /^\d{11}$/.test(code)
    ? weigh(values, [10, 9, 8, 7, 6, 5, 4, 3, 2]) === values[9] && weigh(values, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]) === values[10]
    : /^[0-9A-Z]{12}\d{2}$/.test(code)
      && weigh(values, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === values[12] && weigh(values, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === values[13]
  return valid ? code : null
}

export const formatDocument = (code: string) =>
  code.length === 11 ? code.replace(/^(.{3})(.{3})(.{3})(.{2})$/, '$1.$2.$3-$4') : code.replace(/^(.{2})(.{3})(.{3})(.{4})(.{2})$/, '$1.$2.$3/$4-$5')

export function parseZip(text: string): string | null {
  const digits = text.replace(/\D/g, '')
  return digits.length === 8 ? digits : null
}
export const formatZip = (digits: string) => digits.replace(/^(\d{5})(\d{3})$/, '$1-$2')
