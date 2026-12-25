import { createClient } from '@supabase/supabase-js'
import { expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'

export const PASSWORD = 'senha-de-teste-123'
export const root = postgres('postgresql://postgres:postgres@127.0.0.1:54322/postgres', { max: 2 })
export const unique = (p: string) => `${p}.${randomUUID().slice(0, 8)}`

export async function newUser(username = unique('u')) {
  const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const { data, error } = await supabase.auth.admin.createUser({
    email: `${username}@login.praiaorder.internal`, password: PASSWORD, email_confirm: true,
  })
  if (error) throw error
  return { id: data.user.id, username }
}

export async function newPlace(role = 'owner') {
  const [place] = await root`insert into public.establishments (name) values (${unique('Barraca')}) returning id, name`
  const user = await newUser()
  await root`insert into public.memberships (establishment_id, user_id, role) values (${place.id}, ${user.id}, ${role})`
  return { id: place.id as string, name: place.name as string, user }
}

export async function signIn(page: Page, username: string, password = PASSWORD) {
  await page.goto('/entrar')
  await page.getByLabel('Usuário').fill(username)
  await page.getByLabel('Senha').fill(password)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page).not.toHaveURL(/\/entrar$/)
}
