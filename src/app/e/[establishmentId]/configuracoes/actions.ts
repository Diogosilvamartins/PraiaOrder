'use server'
import { requireUser } from '@/auth/session'
import { removeAccount } from '@/features/online-payment/account'
import { saveImage, updateProfile } from '@/features/profile/profile'
import { updateSettings } from '@/features/settings/update'
import { WEEKDAYS } from '@/features/settings/hours'
import { formAction } from '../page-context'

/** Identidade, endereço e chave Pix: a aba enviada diz quais campos mudam. */
export async function saveProfile(form: FormData) {
  await formAction(form, `configuracoes?aba=${encodeURIComponent(String(form.get('section')))}`, updateProfile)
}

export async function saveOperation(form: FormData) {
  await formAction(form, 'configuracoes?aba=operacao', (userId, input) => updateSettings(userId, {
    establishmentId: input.establishmentId, enabled: input.enabled === 'on', minutes: input.minutes, servicePercent: input.servicePercent,
    acceptingOrders: input.acceptingOrders === 'on', prepMinutes: input.prepMinutes, hoursEnabled: input.hoursEnabled === 'on',
    hours: WEEKDAYS.flatMap((_, weekday) => (`opens-${weekday}` in input ? [{ weekday, opens: input[`opens-${weekday}`], closes: input[`closes-${weekday}`] }] : [])),
  }))
}

export async function disconnect(form: FormData) {
  await formAction(form, 'configuracoes?aba=pagamentos', (userId, input) => removeAccount(userId, input.establishmentId))
}

/** Sem arquivo, remove. Devolve o resultado em vez de navegar: o que foi digitado nos outros campos fica. */
export async function changeImage(form: FormData) {
  const user = await requireUser()
  const file = form.get('file')
  return saveImage(user.id, String(form.get('establishmentId')), form.get('kind'), file instanceof Blob ? Buffer.from(await file.arrayBuffer()) : null)
}
