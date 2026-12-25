const USERNAME = /^[a-z0-9._-]{3,30}$/

export function parseUsername(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.trim().toLowerCase()
  return USERNAME.test(name) ? name : null
}

/** O bcrypt ignora o que passa de 72 bytes, então recusamos em vez de cortar. */
const COMMON = new Set([
  '1234567890', '0123456789', '0987654321', '12345678910', '123456789a', 'a123456789', 'qwertyuiop',
  '1q2w3e4r5t', 'abcdefghij', 'password12', 'password123', 'senha12345', 'senha123456', 'praia12345',
  'praiaorder', 'brasil1234', 'flamengo123', 'iloveyou12',
])

export function parsePassword(value: unknown, username?: string): string | null {
  if (typeof value !== 'string' || value.length < 10) return null
  const lower = value.toLowerCase()
  if (COMMON.has(lower) || new Set(lower).size < 4 || (username && lower.includes(username))) return null
  return new TextEncoder().encode(value).length <= 72 ? value : null
}

/** O Supabase Auth exige e-mail. Este domínio não existe e nada é enviado para ele. */
export const usernameToEmail = (username: string): string => `${username}@login.praiaorder.internal`
