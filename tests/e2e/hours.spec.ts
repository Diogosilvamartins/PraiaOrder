import { expect, test } from '@playwright/test'
import { newPlace, openTable, root, signIn } from './helpers'

test('o dono liga horário, mínimo e ponto da carne, e o cliente sente cada um', async ({ page, browser }) => {
  test.setTimeout(60_000)
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  const place = await newPlace()
  const [category] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'Carnes') returning id`
  await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${place.id}, ${category.id}, 'Picanha', 9000), (${place.id}, ${category.id}, 'Água', 500)`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${place.id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${place.id}, ${sector.id}, 'table', '3') returning qr_token`
  await signIn(page, place.user.username)

  await page.goto(`/e/${place.id}/cardapio`)
  const beef = page.getByTestId('product-Picanha')
  await beef.getByText('Editar e adicionais').click()
  await beef.getByText('Perguntar o ponto da carne').click()
  await beef.getByRole('button', { name: 'Salvar produto' }).click()
  await expect(beef.getByText('Pergunta o ponto')).toBeAttached()

  await page.goto(`/e/${place.id}/configuracoes`)
  await page.getByText('Horário de funcionamento').click()
  // Cabe na largura de um celular pequeno.
  await page.setViewportSize({ width: 360, height: 740 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await page.getByLabel('Segunda, abre').fill('00:00')
  await page.getByLabel('Segunda, fecha').fill('00:00')
  await page.getByRole('button', { name: 'Usar o horário de segunda todos os dias' }).click()
  await expect(page.getByLabel('Domingo, fecha')).toHaveValue('00:00')
  await page.getByText('Pedido mínimo').click()
  await page.getByLabel('Valor mínimo da mesa').fill('20,00')
  await page.getByRole('button', { name: 'Salvar' }).click()
  await expect(page.getByRole('status')).toHaveText('Salvo.')
  const [hours] = await root`select count(*)::int as n from public.opening_hours where establishment_id = ${place.id}`
  expect(hours.n).toBe(7)

  // 00:00 às 00:00 é o dia inteiro.
  const customer = await (await browser.newContext()).newPage()
  await openTable(customer, `/q/${spot.qr_token}`)
  await customer.getByRole('button', { name: 'Adicionar Água' }).click()
  await expect(customer.getByText('Faltam R$ 15,00')).toBeVisible()
  await expect(customer.getByRole('button', { name: 'Enviar pedido' })).toBeDisabled()
  await customer.getByText('Mal passada').click()
  await customer.getByRole('button', { name: 'Adicionar Picanha' }).click()
  await customer.getByRole('button', { name: 'Enviar pedido' }).click()
  await expect(customer.getByText('Pedido 1 recebido.')).toBeVisible()

  await page.goto(`/e/${place.id}/pedidos`)
  await page.getByRole('button', { name: 'Ver o pedido 1' }).click()
  await expect(page.getByRole('dialog', { name: 'Pedido 1' })).toContainText('Ponto da carne: Mal passada')
  expect(errors).toEqual([])

  await root`delete from public.opening_hours where establishment_id = ${place.id}`
  await expect(customer.getByText('Fechado para pedidos agora.')).toBeVisible({ timeout: 20_000 })
  await expect(customer.getByRole('button', { name: 'Adicionar Água' })).toBeDisabled()
})
