'use server'
import { changeStock } from '@/features/stock/manage'
import { formAction } from '../page-context'

export async function change(form: FormData) {
  await formAction(form, 'estoque', changeStock)
}
