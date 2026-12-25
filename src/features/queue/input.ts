import { z } from 'zod'
import { parseWhatsapp } from '@/features/customer/identity'
import { identityInput } from '@/features/customer/identity-input'

/** Quem entra pelo QR precisa dar o WhatsApp; a equipe pode incluir alguém que está ali na frente só com o nome. */
export function partyInput(phoneRequired: boolean) {
  return z.object({
    name: identityInput.shape.name,
    whatsapp: z.string().max(30).transform((text, ctx) => {
      if (!text.trim() && !phoneRequired) return null
      const digits = parseWhatsapp(text)
      if (!digits) ctx.addIssue({ code: 'custom', message: 'inválido' })
      return digits
    }),
    party: z.coerce.number().int().min(1).max(50),
  })
}
