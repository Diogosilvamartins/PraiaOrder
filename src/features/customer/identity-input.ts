import { z } from 'zod'
import { parseWhatsapp } from './identity'

// Separado de identity.ts para o Zod não ir para o celular do cliente.
export const identityInput = z.object({
  name: z.string().trim().min(2).max(60).regex(/\p{L}/u),
  whatsapp: z.string().max(30).transform(parseWhatsapp).pipe(z.string()),
})
