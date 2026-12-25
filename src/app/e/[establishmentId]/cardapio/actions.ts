'use server'
import { changeMenu } from '@/features/menu/manage'
import { formAction } from '../page-context'

export async function change(form: FormData) {
  await formAction(form, 'cardapio', changeMenu)
}
