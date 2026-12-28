import { expect, type Page } from '@playwright/test'
import { hashPassword } from 'better-auth/crypto'
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'

export const PASSWORD = 'senha-de-teste-123'
export const root = postgres('postgresql://postgres:postgres@127.0.0.1:54322/praia', { max: 2 })
export const unique = (p: string) => `${p}.${randomUUID().slice(0, 8)}`

export async function newUser(username = unique('u')) {
  const hash = await hashPassword(PASSWORD)
  const [user] = await root`
    insert into auth."user" (name, email, "emailVerified", username, "displayUsername")
    values (${username}, ${`${username}@login.praiaorder.internal`}, true, ${username}, ${username}) returning id`
  await root`insert into auth.account ("userId", "accountId", "providerId", password)
    values (${user.id}, ${user.id}::text, 'credential', ${hash})`
  return { id: user.id as string, username }
}

export async function newPlace(role = 'owner') {
  const [place] = await root`insert into public.establishments (name) values (${unique('Barraca')}) returning id, name`
  const user = await newUser()
  await root`insert into public.memberships (establishment_id, user_id, role) values (${place.id}, ${user.id}, ${role})`
  return { id: place.id as string, name: place.name as string, user }
}

export async function addStaff(establishmentId: string, role: string) {
  const user = await newUser()
  await root`insert into public.memberships (establishment_id, user_id, role) values (${establishmentId}, ${user.id}, ${role})`
  return user
}

/** Lê o QR e diz quem é, como o cliente faz. */
export async function openTable(page: Page, url: string) {
  await page.goto(url)
  await page.getByLabel('Nome').fill('Ana Souza')
  await page.getByLabel('WhatsApp').fill('(73) 99999-0000')
  await page.getByRole('button', { name: 'Ver o cardápio' }).click()
  await expect(page.getByRole('searchbox', { name: 'Buscar no cardápio' })).toBeVisible()
}

/** Abre a gaveta do carrinho pela barra de baixo. */
export async function openCart(page: Page) {
  await page.getByRole('button', { name: /^\d+ (item|itens) R\$/ }).click()
  const cart = page.getByRole('dialog', { name: 'Seu pedido' })
  await expect(cart).toBeVisible()
  return cart
}

export async function sendOrder(page: Page) {
  await (await openCart(page)).getByRole('button', { name: 'Enviar pedido' }).click()
  await expect(page.getByText(/^Pedido \d+ recebido\.$/)).toBeVisible()
}

/** Troca de tela no celular do cliente. */
export const customerTab = (page: Page, name: 'Cardápio' | 'Pedidos' | 'Conta') =>
  page.getByRole('navigation', { name: 'Telas' }).getByRole('button', { name }).click()

/** Entra com a ajuda automática desligada, para ela não cobrir a tela. O teste da ajuda cuida dela. */
export async function signIn(page: Page, username: string, password = PASSWORD, welcome = false) {
  if (!welcome) await page.addInitScript(() => localStorage.setItem('praia-ajuda-desligada', '1'))
  await page.goto('/entrar')
  await page.getByLabel('Usuário').fill(username)
  await page.getByLabel('Senha').fill(password)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page).not.toHaveURL(/\/entrar$/)
}

/** Liga a proteção direto na tabela, sem as condições de `set_payment_level`: só para montar cenários. */
export async function protectPayments(establishmentId: string, level: 'online' | 'completa') {
  await root`insert into public.payment_protection (establishment_id, level) values (${establishmentId}, ${level})
    on conflict (establishment_id) do update set level = excluded.level, changed_at = now()`
}

/** O dono conecta a conta, como na tela. O Mercado Pago de mentira precisa estar de pé. */
export async function connectMercadoPago(page: Page, place: { id: string; user: { username: string } }) {
  await signIn(page, place.user.username)
  // O redirecionamento é parado na origem: o Playwright não intercepta o destino dele.
  let state: string | null = null
  await page.route('**/mercado-pago/conectar?*', async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    state = new URL(response.headers().location).searchParams.get('state')
    await route.fulfill({ status: 200, contentType: 'text/html', body: 'Mercado Pago', headers: { 'Set-Cookie': response.headers()['set-cookie'] } })
  })
  await page.goto(`/e/${place.id}/configuracoes?aba=pagamentos`)
  await page.getByRole('link', { name: 'Conectar Mercado Pago' }).click()
  await expect(page.getByText('Mercado Pago', { exact: true })).toBeVisible()
  await page.goto(`/mercado-pago/retorno?code=abc&state=${state}`)
  await expect(page.getByText('Mercado Pago conectado. Os clientes já podem')).toBeVisible()
}
