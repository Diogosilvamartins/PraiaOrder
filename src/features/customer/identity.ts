/**
 * WhatsApp só com dígitos e código do país, como o link wa.me pede.
 * Sem "+", vale celular do Brasil com DDD; com "+", número de qualquer país.
 */
export function parseWhatsapp(text: string): string | null {
  const digits = text.replace(/\D/g, '')
  if (text.trim().startsWith('+') && !digits.startsWith('55')) return /^[1-9]\d{7,14}$/.test(digits) ? digits : null
  const local = digits.replace(/^0/, '').replace(/^55(?=\d{11}$)/, '')
  return /^[1-9][1-9]9\d{8}$/.test(local) ? `55${local}` : null
}

/** O WhatsApp de um estabelecimento também pode ser um telefone fixo. */
export function parseBusinessPhone(text: string): string | null {
  const local = text.replace(/\D/g, '').replace(/^0/, '').replace(/^55(?=\d{10}$)/, '')
  return parseWhatsapp(text) ?? (/^[1-9][1-9][2-5]\d{7}$/.test(local) ? `55${local}` : null)
}

/** "(73) 99999-0000" para a equipe ler; de outro país, "+" e os dígitos. */
export const formatWhatsapp = (digits: string) =>
  digits.replace(/^55(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3').replace(/^(\d+)$/, '+$1')
