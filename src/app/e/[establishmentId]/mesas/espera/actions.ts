'use server'
import { addToWaitlist } from '@/features/floor/floor'
import { formAction } from '../../page-context'

export async function add(form: FormData) {
  await formAction(form, 'mesas/espera', addToWaitlist)
}
