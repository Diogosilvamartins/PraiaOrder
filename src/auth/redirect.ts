/** Aceita só caminho interno, para o `?next=` não mandar ninguém para outro site. */
export function safeNext(value: string | null | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return '/'
  if (/[\\\u0000-\u001f]/.test(value)) return '/'
  return value
}
