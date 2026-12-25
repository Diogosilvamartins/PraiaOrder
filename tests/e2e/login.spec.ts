import { expect, test } from '@playwright/test'
import { newPlace, root, signIn, unique } from './helpers'

test('rota protegida manda para o login e volta depois de entrar', async ({ page }) => {
  const place = await newPlace()
  await page.goto(`/e/${place.id}`)
  await expect(page).toHaveURL(/\/entrar\?next=/)
  await page.getByLabel('Usuário').fill(place.user.username)
  await page.getByLabel('Senha').fill('senha-de-teste-123')
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page.getByRole('heading', { name: place.name })).toBeVisible()
})

test('senha errada e usuário inexistente mostram a mesma mensagem', async ({ page }) => {
  const place = await newPlace()
  for (const username of [place.user.username, unique('ninguem')]) {
    await page.goto('/entrar')
    await page.getByLabel('Usuário').fill(username)
    await page.getByLabel('Senha').fill('senha-errada-123')
    await page.getByRole('button', { name: 'Entrar' }).click()
    await expect(page.getByRole('status')).toHaveText('Usuário ou senha incorretos.')
  }
})

test('o cookie de sessão é HttpOnly, a CSP vem com nonce e sair encerra a sessão', async ({ page, context }) => {
  const place = await newPlace()
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await signIn(page, place.user.username)
  const auth = (await context.cookies()).filter((c) => c.name === 'praia.session_token')
  expect(auth.length).toBeGreaterThan(0)
  expect(auth.every((c) => c.httpOnly && c.sameSite === 'Lax')).toBe(true)
  const response = await page.goto('/')
  expect(response!.headers()['content-security-policy']).toContain("'nonce-")
  await page.getByRole('button', { name: 'Abrir menu' }).click()
  await page.getByRole('button', { name: 'Sair' }).click()
  await expect(page).toHaveURL(/\/entrar/)
  await page.goto(`/e/${place.id}`)
  await expect(page).toHaveURL(/\/entrar/)
  expect(errors).toEqual([])
})

test('sessão que deixou de valer volta para a mesma página depois do login', async ({ page }) => {
  const place = await newPlace()
  await signIn(page, place.user.username)
  await root`delete from auth.session where "userId" = ${place.user.id}`
  await page.goto('/senha')
  await expect(page).toHaveURL(/\/entrar\?next=%2Fsenha$/)
})

test('a pessoa troca a própria senha e continua conectada', async ({ page }) => {
  const place = await newPlace()
  await signIn(page, place.user.username)
  await page.goto('/senha')
  await page.getByLabel('Senha atual').fill('senha-de-teste-123')
  await page.getByLabel('Senha nova').fill('vento-sul-forte-1')
  await page.getByRole('button', { name: 'Trocar senha' }).click()
  await expect(page.getByRole('status')).toHaveText('Senha trocada.')
  await page.goto('/')
  await page.getByRole('button', { name: 'Abrir menu' }).click()
  await page.getByRole('button', { name: 'Sair' }).click()
  await signIn(page, place.user.username, 'vento-sul-forte-1')
})
