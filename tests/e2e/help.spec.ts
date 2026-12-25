import { expect, test } from '@playwright/test'
import { newPlace, PASSWORD, signIn } from './helpers'

test('a ajuda abre sozinha para o dono, toca as cenas e pode ser desligada', async ({ page, context }) => {
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  const place = await newPlace()
  await signIn(page, place.user.username, PASSWORD, true)
  // O login do dono já cai no Início, onde a ajuda abre.
  const welcome = page.getByRole('dialog', { name: 'Bem-vindo! Veja como funciona' })
  await expect(welcome.getByText('Cena 1 de 6')).toBeVisible()
  await expect(welcome.getByText('Cena 2 de 6')).toBeVisible({ timeout: 9000 })
  await welcome.getByRole('button', { name: 'Pausar' }).click()
  await welcome.getByRole('button', { name: 'Próxima cena' }).click()
  await expect(welcome.getByRole('heading', { name: 'Taxa de serviço' })).toBeVisible()
  await welcome.getByLabel('Não mostrar sozinho').check()
  await welcome.getByRole('button', { name: 'Fechar' }).click()
  await expect(welcome).toHaveCount(0)

  // Uma visita nova, no mesmo aparelho: continua desligada.
  const again = await context.newPage()
  await again.goto(`/e/${place.id}`)
  await expect(again.getByText('Som ligado').or(again.getByText('ligar o som'))).toBeVisible()
  await again.waitForTimeout(500)
  await expect(again.getByRole('dialog')).toHaveCount(0)

  await page.goto(`/e/${place.id}/ajuda`)
  await expect(page.getByLabel('Não mostrar sozinho')).toBeChecked()
  await page.getByRole('button', { name: 'Próximo: Cardápio' }).click()
  await page.getByRole('link', { name: 'Abrir Cardápio' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Cardápio' })).toBeVisible()
  expect(errors).toEqual([])
})

test('a cozinha não é interrompida e vê só o próprio treinamento', async ({ page }) => {
  const place = await newPlace('kitchen')
  await signIn(page, place.user.username, PASSWORD, true)
  await page.goto(`/e/${place.id}`)
  await page.waitForTimeout(500)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('main').getByRole('link', { name: 'Ajuda e treinamento' }).click()
  await expect(page.getByRole('list', { name: 'Módulos' }).getByRole('button')).toHaveCount(1)
  await expect(page.getByRole('link', { name: 'Abrir Pedidos' })).toBeVisible()
})
