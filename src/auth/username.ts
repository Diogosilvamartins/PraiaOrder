const USERNAME = /^[a-z0-9._-]{3,30}$/

export function parseUsername(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.trim().toLowerCase()
  return USERNAME.test(name) ? name : null
}

/** O bcrypt ignora o que passa de 72 bytes, então recusamos em vez de cortar. */
export function parsePassword(value: unknown): string | null {
  if (typeof value !== 'string' || value.length < 10) return null
  return new TextEncoder().encode(value).length <= 72 ? value : null
}

/** O Supabase Auth exige e-mail. Este domínio não existe e nada é enviado para ele. */
export const usernameToEmail = (username: string): string => `${username}@login.praiaorder.internal`
