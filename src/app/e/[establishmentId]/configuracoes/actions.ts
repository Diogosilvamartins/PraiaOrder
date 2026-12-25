'use server'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { requireUser } from '@/auth/session'
import { updateApproval } from '@/features/settings/update'

export async function save(form: FormData) {
  const user = await requireUser()
  const establishmentId = String(form.get('establishmentId') ?? '')
  const result = await updateApproval(user.id, {
    establishmentId, enabled: form.get('enabled') === 'on', minutes: form.get('minutes'), servicePercent: form.get('servicePercent') ?? undefined,
  })
  if (!z.uuid().safeParse(establishmentId).success) redirect('/')
  redirect(`/e/${establishmentId}/configuracoes?m=${result}`)
}
