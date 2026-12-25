export const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'] as const
export type DayHours = { weekday: number; opens: string; closes: string }
export type NextOpening = { days: number; weekday: number; time: string }

/** "hoje às 09:00", "amanhã às 09:00" ou "segunda às 09:00". */
export function openingLabel({ days, weekday, time }: NextOpening) {
  const day = days === 0 ? 'hoje' : days === 1 ? 'amanhã' : WEEKDAYS[weekday].toLowerCase()
  return `${day} às ${time}`
}
