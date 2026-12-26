import 'server-only'
import { notFound, redirect } from 'next/navigation'
import { z } from 'zod'
import { sees, type Action } from '@/auth/permissions'
import { requireUser } from '@/auth/session'
import { memberContext } from '@/features/team/queries'

/** Quem abre a página precisa ser da equipe e, se houver `action`, ter o perfil certo, com a área visível para ele. */
export async function pageContext(params: Promise<{ establishmentId: string }>, action?: Action) {
  const user = await requireUser()
  const place = await memberContext(user.id, (await params).establishmentId)
  if (place.status !== 'active' || (action && !sees(place, action))) notFound()
  return { user, place }
}

/** Autentica, aplica a mudança e volta para a tela, que pode levar a própria busca (`mesas?aba=x`), com o resultado. */
export async function formAction(form: FormData, page: string, change: (userId: string, input: Record<string, string>) => Promise<string>): Promise<never> {
  const user = await requireUser()
  const input = Object.fromEntries([...form].map(([k, v]) => [k, String(v)]))
  const result = await change(user.id, input)
  redirect(z.uuid().safeParse(input.establishmentId).success ? `/e/${input.establishmentId}/${page}${page.includes('?') ? '&' : '?'}m=${result}` : '/')
}
