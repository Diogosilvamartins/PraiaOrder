'use server'
import { revalidatePath } from 'next/cache'
import { requireUser } from '@/auth/session'
import { removeAccount } from '@/features/online-payment/account'
import { saveImage, updateProfile } from '@/features/profile/profile'
import { updateAreas, updateCustomerPays, updateDelivery, updatePalette, updateSettings } from '@/features/settings/update'
import { WEEKDAYS } from '@/features/settings/hours'
import { formAction } from '../page-context'

/** Identidade, endereço e chave Pix: a aba enviada diz quais campos mudam. */
export async function saveProfile(form: FormData) {
  await formAction(form, `configuracoes?aba=${encodeURIComponent(String(form.get('section')))}`, updateProfile)
}

export async function saveOperation(form: FormData) {
  await formAction(form, 'configuracoes?aba=operacao', (userId, input) => updateSettings(userId, {
    establishmentId: input.establishmentId, enabled: input.enabled === 'on', minutes: input.minutes, servicePercent: input.servicePercent, commissionPercent: input.commissionPercent,
    acceptingOrders: input.acceptingOrders === 'on', callsToWaiter: input.callsToWaiter === 'on', prepMinutes: input.prepMinutes, hoursEnabled: input.hoursEnabled === 'on',
    hours: WEEKDAYS.flatMap((_, weekday) => (`opens-${weekday}` in input ? [{ weekday, opens: input[`opens-${weekday}`], closes: input[`closes-${weekday}`] }] : [])),
  }))
}

export async function saveDelivery(form: FormData) {
  await formAction(form, 'configuracoes?aba=delivery', (userId, input) => updateDelivery(userId, {
    establishmentId: input.establishmentId, enabled: input.enabled === 'on', fee: input.fee, point: input.point,
    radius: input.limited === 'on' ? input.radius : null,
  }))
}

/** Um toque na cor já salva. */
export async function savePalette(form: FormData) {
  await formAction(form, 'configuracoes?aba=aparencia', async (userId, input) => {
    const result = await updatePalette(userId, { establishmentId: input.establishmentId, palette: input.palette })
    // A cor mora no layout, que a volta para a mesma tela não redesenha sozinha.
    if (result === 'ok') revalidatePath(`/e/${input.establishmentId}`, 'layout')
    return result
  })
}

export async function saveAreas(form: FormData) {
  await formAction(form, 'configuracoes?aba=acessos', (userId, input) => updateAreas(userId, input.establishmentId, new Set(Object.keys(input))))
}

export async function saveCustomerPays(form: FormData) {
  await formAction(form, 'configuracoes?aba=pagamentos', (userId, input) => updateCustomerPays(userId, input.establishmentId, input.customerPays === 'on'))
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
