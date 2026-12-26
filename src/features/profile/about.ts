import type { PublicEvent } from '@/features/events/types'

/** O que o cliente vê do estabelecimento. `logo` e `banner` são ids para `/imagem/<id>`. */
export type About = {
  name: string; prepMinutes: number; description: string; whatsapp: string | null; address: string; landmark: string
  logo: string | null; banner: string | null; events: PublicEvent[]
}
