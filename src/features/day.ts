/** Dias como 'AAAA-MM-DD', sempre no fuso das barracas. */
export const today = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bahia' }).format(now)

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export const isDay = (text: string | undefined): text is string => {
  if (!text || !/^20\d\d-\d\d-\d\d$/.test(text)) return false
  const date = new Date(`${text}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text
}

const format = (options: Intl.DateTimeFormatOptions) => {
  const formatter = new Intl.DateTimeFormat('pt-BR', { ...options, timeZone: 'UTC' })
  return (day: string) => formatter.format(new Date(`${day}T00:00:00Z`))
}
export const shortDay = format({ day: '2-digit', month: '2-digit' })
export const fullDay = format({ day: '2-digit', month: '2-digit', year: 'numeric' })
export const weekDay = format({ weekday: 'short', day: '2-digit', month: '2-digit' })
export const monthName = format({ month: 'long', year: 'numeric' })
