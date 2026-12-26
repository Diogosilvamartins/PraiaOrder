import { expect, test } from '@playwright/test'
import { addStaff, newPlace, newUser, root, signIn, unique } from './helpers'

test('o dono cria um login, o funcionário entra e não abre Usuários', async ({ page, browser }) => {
  const place = await newPlace()
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/usuarios`)
  const waiter = unique('garcom')
  await page.getByRole('button', { name: 'Novo usuário' }).click()
  await page.getByRole('textbox', { name: 'Usuário' }).fill(waiter)
  await page.getByLabel('Senha', { exact: true }).fill('senha-do-garcom-1')
  await page.getByRole('button', { name: 'Criar usuário' }).click()
  await expect(page.getByRole('status')).toHaveText('Salvo.')
  await expect(page.getByTestId(`member-${waiter}`)).toContainText('Garçom')

  const other = await (await browser.newContext()).newPage()
  await signIn(other, waiter, 'senha-do-garcom-1')
  await other.goto(`/e/${place.id}`)
  await expect(other.getByText('Seu perfil: Garçom')).toBeVisible()
  expect((await other.goto(`/e/${place.id}/usuarios`))!.status()).toBe(404)

  await page.getByTestId(`member-${waiter}`).getByText('Gerenciar').click()
  page.once('dialog', (d) => void d.accept())
  await page.getByTestId(`member-${waiter}`).getByRole('button', { name: 'Remover da equipe' }).click()
  await expect(page.getByTestId(`member-${waiter}`)).toHaveCount(0)
  await other.goto(`/e/${place.id}`)
  await expect(other).toHaveURL(/\/entrar/)
})

test('o gerente abre Usuários, muda quem está abaixo e não mexe no dono; em Configurações só Operação, Delivery e Cores', async ({ page }) => {
  const place = await newPlace()
  const [manager, waiter] = [await addStaff(place.id, 'manager'), await addStaff(place.id, 'waiter')]
  await signIn(page, manager.username)
  await page.goto(`/e/${place.id}/usuarios`)
  await expect(page.getByTestId(`member-${place.user.username}`).getByRole('button')).toHaveCount(0)
  await expect(page.getByTestId(`member-${manager.username}`).getByRole('button')).toHaveCount(0)
  await page.getByTestId(`member-${waiter.username}`).getByText('Gerenciar').click()
  await expect(page.getByLabel('Função').getByRole('option')).toHaveText(['Caixa', 'Garçom', 'Cozinha', 'Bar', 'Entregador'])
  await page.getByLabel('Função').selectOption('cashier')
  await page.getByRole('button', { name: 'Trocar função' }).click()
  await expect(page.getByTestId(`member-${waiter.username}`)).toContainText('Caixa')
  await page.goto(`/e/${place.id}/configuracoes?aba=pagamentos`)
  const tabs = page.getByRole('navigation', { name: 'Partes do perfil' })
  await expect(tabs.getByRole('link')).toHaveText(['Operação', 'Delivery', 'Cores'])
  await expect(page.getByLabel('Chave Pix')).toHaveCount(0)
  await page.getByLabel('Prazo em minutos').fill('8')
  await page.getByRole('button', { name: 'Salvar' }).click()
  await expect(page.getByRole('status')).toHaveText('Salvo.')
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/config-gerente.png` })
  await tabs.getByRole('link', { name: 'Delivery' }).click()
  await expect(page.getByRole('button', { name: 'Salvar' })).toBeVisible()
})

test('quem é de outro estabelecimento recebe 404', async ({ page }) => {
  const [a, b] = [await newPlace(), await newPlace()]
  await signIn(page, a.user.username)
  for (const path of ['', '/usuarios', '/configuracoes']) {
    expect((await page.goto(`/e/${b.id}${path}`))!.status()).toBe(404)
  }
})

test('o dono desliga a aprovação automática e define o prazo', async ({ page }) => {
  const place = await newPlace()
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/configuracoes?aba=operacao`)
  const enabled = page.getByRole('switch', { name: 'Aprovar automaticamente' })
  const minutes = page.getByLabel('Prazo em minutos')
  const save = async () => {
    await page.getByRole('button', { name: 'Salvar' }).click()
    await expect(page.getByText('Alterações ainda não salvas.')).toHaveCount(0)
    await expect(page.getByRole('status')).toHaveText('Salvo.')
    await page.goto(`/e/${place.id}/configuracoes?aba=operacao`)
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

test('o dono liga a taxa de serviço, digita a própria porcentagem e desliga', async ({ page }) => {
  const place = await newPlace()
  const saved = async () => (await root`select service_percent, auto_approve_minutes from public.establishments where id = ${place.id}`)[0]
  const save = async () => {
    await page.getByRole('button', { name: 'Salvar' }).click()
    await expect(page.getByRole('status')).toHaveText('Salvo.')
    await page.goto(`/e/${place.id}/configuracoes?aba=operacao`)
  }
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/configuracoes?aba=operacao`)
  const fee = page.getByRole('switch', { name: 'Taxa de serviço' })
  await expect(fee).not.toBeChecked()
  const percent = page.getByLabel('Porcentagem da taxa')
  await expect(percent).toHaveCount(0)
  await page.getByText('Taxa de serviço').click()
  await expect(percent).toHaveValue('')
  await percent.fill('35')
  await save()
  expect(await saved()).toEqual({ service_percent: 35, auto_approve_minutes: 5 })
  await expect(percent).toHaveValue('35')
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
  await expect(other.getByRole('link', { name: 'Usuários' })).toHaveCount(0)
})

test('o dono esconde Mesas do garçom e escolhe a cor de toda a equipe', async ({ page, browser }) => {
  const place = await newPlace()
  const waiter = await addStaff(place.id, 'waiter')
  const other = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage()
  await signIn(other, waiter.username)
  await other.goto(`/e/${place.id}`)
  const menu = other.getByRole('navigation', { name: 'Menu do painel' })
  await expect(menu.getByRole('link', { name: 'Mesas' })).toBeVisible()

  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/configuracoes?aba=acessos`)
  await page.getByRole('group', { name: 'Garçom' }).getByRole('switch', { name: 'Mesas' }).click({ force: true })
  await page.getByRole('button', { name: 'Salvar' }).click()
  await expect(page.getByRole('status')).toHaveText('Salvo.')
  await expect(page.getByRole('group', { name: 'Garçom' }).getByRole('switch', { name: 'Mesas' })).not.toBeChecked()
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/acessos.png` })
  await page.getByRole('navigation', { name: 'Partes do perfil' }).getByRole('link', { name: 'Cores' }).click()
  await page.getByRole('button', { name: 'Verde' }).click()
  await expect(page.getByRole('button', { name: 'Verde' })).toHaveAttribute('aria-pressed', 'true')
  // Na própria tela de quem escolheu, sem recarregar.
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(238, 241, 236)')
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/cores.png` })

  await other.reload()
  await expect(menu.getByRole('link', { name: 'Mesas' })).toHaveCount(0)
  await expect(menu.getByRole('link', { name: 'Comandas' })).toBeVisible()
  expect(await other.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(238, 241, 236)')
  expect((await other.goto(`/e/${place.id}/mesas`))!.status()).toBe(404)
})
