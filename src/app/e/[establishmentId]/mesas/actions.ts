'use server'
import { changeSpots } from '@/features/spots/manage'
import { formAction } from '../page-context'

export async function change(form: FormData) {
  await formAction(form, 'mesas/qr', changeSpots)
}
