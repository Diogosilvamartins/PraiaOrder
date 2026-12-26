'use server'
import { requireUser } from '@/auth/session'
import { changeMenu } from '@/features/menu/manage'
import { saveProduct } from '@/features/menu/save-product'
import { formAction } from '../page-context'

export async function change(form: FormData) {
  await formAction(form, 'cardapio', changeMenu)
}

/** Devolve o resultado em vez de navegar: se falhar, o que foi digitado continua na tela. */
export async function save(form: FormData) {
  const user = await requireUser()
  const file = form.get('image')
  form.delete('image')
  const input = Object.fromEntries([...form].map(([k, v]) => [k, String(v)]))
  return saveProduct(user.id, input, file instanceof Blob ? Buffer.from(await file.arrayBuffer()) : null)
}
