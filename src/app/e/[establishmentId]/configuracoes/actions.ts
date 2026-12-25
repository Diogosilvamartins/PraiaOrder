'use server'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { requireUser } from '@/auth/session'
import { removeAccount } from '@/features/online-payment/account'
import { updateSettings } from '@/features/settings/update'
import { WEEKDAYS } from '@/features/settings/hours'
import { formAction } from '../page-context'

export async function save(form: FormData) {
  const user = await requireUser()
  const establishmentId = String(form.get('establishmentId') ?? '')
  const result = await updateSettings(user.id, {
    establishmentId, enabled: form.get('enabled') === 'on', minutes: form.get('minutes'), servicePercent: form.get('servicePercent') ?? undefined,
    minOrderEnabled: form.get('minOrderEnabled') === 'on', minOrder: form.get('minOrder') ?? undefined,
    hoursEnabled: form.get('hoursEnabled') === 'on',
    hours: WEEKDAYS.flatMap((_, weekday) => (form.has(`opens-${weekday}`) ? [{ weekday, opens: form.get(`opens-${weekday}`), closes: form.get(`closes-${weekday}`) }] : [])),
  })
  if (!z.uuid().safeParse(establishmentId).success) redirect('/')
  redirect(`/e/${establishmentId}/configuracoes?m=${result}`)
}

export async function disconnect(form: FormData) {
  await formAction(form, 'configuracoes', (userId, input) => removeAccount(userId, input.establishmentId))
}
