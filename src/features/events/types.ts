export type PublicEvent = { id: string; title: string; description: string; startsAt: string | null; image: string | null }
/** `when` é a data e a hora da Bahia, no formato do campo. `over` já não aparece para o cliente. */
export type StaffEvent = PublicEvent & { when: string; active: boolean; over: boolean }

const format = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Bahia' })
export const eventDate = (startsAt: string) => format.format(new Date(startsAt))
