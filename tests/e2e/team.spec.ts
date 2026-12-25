import { expect, test } from '@playwright/test'
import { newPlace, newUser, root, signIn, unique } from './helpers'

test('o dono cria um login, o funcionário entra e não vê a equipe', async ({ page, browser }) => {
  const place = await newPlace()
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/equipe`)
  const waiter = unique('garcom')
  await page.getByRole('button', { name: 'Novo login' }).click()
  await page.getByLabel('Usuário').fill(waiter)
  await page.getByLabel('Senha', { exact: true }).fill('senha-do-garcom-1')
  await page.getByRole('button', { name: 'Criar login' }).click()
  await expect(page.getByRole('status')).toHaveText('Salvo.')
  await expect(page.getByTestId(`member-${waiter}`)).toContainText('Garçom')

  const other = await (await browser.newContext()).newPage()
  await signIn(other, waiter, 'senha-do-garcom-1')
  await other.goto(`/e/${place.id}`)
  await expect(other.getByText('Seu perfil: Garçom')).toBeVisible()
  expect((await other.goto(`/e/${place.id}/equipe`))!.status()).toBe(404)

  await page.getByTestId(`member-${waiter}`).getByText('Senha e remoção').click()
  page.once('dialog', (d) => void d.accept())
  await page.getByTestId(`member-${waiter}`).getByRole('button', { name: 'Remover da equipe' }).click()
  await expect(page.getByTestId(`member-${waiter}`)).toHaveCount(0)
  await other.goto(`/e/${place.id}`)
  await expect(other).toHaveURL(/\/entrar/)
})

test('quem é de outro estabelecimento recebe 404', async ({ page }) => {
  const [a, b] = [await newPlace(), await newPlace()]
  await signIn(page, a.user.username)
  for (const path of ['', '/equipe', '/configuracoes']) {
    expect((await page.goto(`/e/${b.id}${path}`))!.status()).toBe(404)
  }
})

test('o dono desliga a aprovação automática e define o prazo', async ({ page }) => {
  const place = await newPlace()
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/configuracoes`)
  const enabled = page.getByRole('switch', { name: 'Aprovar automaticamente' })
  const minutes = page.getByLabel('Prazo em minutos')
  const save = async () => {
    await page.getByRole('button', { name: 'Salvar' }).click()
    await expect(page.getByText('Alterações ainda não salvas.')).toHaveCount(0)
    await expect(page.getByRole('status')).toHaveText('Salvo.')
    await page.goto(`/e/${place.id}/configuracoes`)
  }
  await expect(enabled).toBeChecked()
  await expect(minutes).toHaveValue('5')
  await minutes.fill('10')
  await save()
  await expect(minutes).toHaveValue('10')

  // Desligado, o prazo some da tela, mas volta como estava ao ligar de novo.
  await page.getByText('Aprovar automaticamente').click()
  await expect(minutes).toHaveCount(0)
  await save()
  await expect(enabled).not.toBeChecked()
  await expect(minutes).toHaveCount(0)
  await enabled.focus()
  await page.keyboard.press('Space')
  await expect(minutes).toHaveValue('10')
})

test('o dono liga a taxa de serviço com um toque, escolhe quanto e desliga', async ({ page }) => {
  const place = await newPlace()
  const saved = async () => (await root`select service_percent, auto_approve_minutes from public.establishments where id = ${place.id}`)[0]
  const save = async () => {
    await page.getByRole('button', { name: 'Salvar' }).click()
    await expect(page.getByRole('status')).toHaveText('Salvo.')
    await page.goto(`/e/${place.id}/configuracoes`)
  }
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/configuracoes`)
  const fee = page.getByRole('switch', { name: 'Taxa de serviço' })
  await expect(fee).not.toBeChecked()
  await expect(page.getByRole('radio')).toHaveCount(0)
  await page.getByText('Taxa de serviço').click()
  await expect(page.getByRole('radio', { name: '10%' })).toBeChecked()
  await page.getByText('12%').click()
  await save()
  expect(await saved()).toEqual({ service_percent: 12, auto_approve_minutes: 5 })
  await expect(page.getByRole('radio', { name: '12%' })).toBeChecked()
  await page.getByText('Taxa de serviço').click()
  await save()
  await expect(fee).not.toBeChecked()
  expect(await saved()).toEqual({ service_percent: 0, auto_approve_minutes: 5 })
})

test('o admin cria um estabelecimento com o login do dono e o suspende', async ({ page, browser }) => {
  const boss = await newUser()
  await root`insert into public.platform_admins (user_id) values (${boss.id})`
  await signIn(page, boss.username)
  await page.goto('/plataforma')
  const name = unique('Nova'), owner = unique('dono')
  await page.getByLabel('Nome do estabelecimento').fill(name)
  await page.getByLabel('Usuário do dono').fill(owner)
  await page.getByLabel('Senha do dono').fill('senha-do-dono-123')
  await page.getByRole('button', { name: 'Criar estabelecimento' }).click()
  await page.getByTestId(`place-${name}`).getByRole('button', { name: 'Suspender' }).click()
  await expect(page.getByTestId(`place-${name}`)).toContainText('Suspenso')

  const other = await (await browser.newContext()).newPage()
  await signIn(other, owner, 'senha-do-dono-123')
  await other.getByRole('link', { name: new RegExp(name) }).click()
  await expect(other.getByRole('status')).toContainText('suspenso')
  await expect(other.getByRole('link', { name: 'Equipe' })).toHaveCount(0)
})
