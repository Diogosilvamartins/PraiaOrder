import { expect, test } from '@playwright/test'
import { addStaff, newPlace, openTable, root, signIn } from './helpers'

async function placeWithTables(labels: [string, number][]) {
  const place = await newPlace()
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${place.id}, 'Areia') returning id`
  const qr: Record<string, string> = {}
  for (const [label, seats] of labels) {
    const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label, seats) values (${place.id}, ${sector.id}, 'table', ${label}, ${seats}) returning qr_token`
    qr[label] = spot.qr_token
  }
  return { ...place, qr }
}

test('o garçom vê a mesa ocupar sozinha, atende o chamado e libera', async ({ page, browser }) => {
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  const place = await placeWithTables([['1', 4], ['2', 4]])
  const waiter = await addStaff(place.id, 'waiter')
  await signIn(page, waiter.username)
  await page.goto(`/e/${place.id}/mesas`)
  await expect(page.getByTestId('floor-1')).toContainText('Livre')
  await expect(page.getByRole('link', { name: 'Setores e QR' })).toHaveCount(0)

  const customer = await (await browser.newContext()).newPage()
  await page.goto(`/e/${place.id}/mesas`)
  await customer.goto(`/q/${place.qr['1']}`)
  await customer.getByLabel('Nome').fill('Ana')
  await customer.getByLabel('WhatsApp').fill('(73) 99999-0000')
  await customer.getByRole('button', { name: 'Ver o cardápio' }).click()
  await customer.getByRole('button', { name: 'Chamar garçom' }).click()
  await expect(page.getByTestId('floor-1')).toContainText('Chamando', { timeout: 20_000 })
  await expect(page.getByTestId('floor-1')).toContainText('Ocupada')
  await page.getByRole('button', { name: 'Atender Mesa 1' }).click()
  await expect(page.getByTestId('floor-1')).not.toContainText('Chamando')

  await page.getByRole('button', { name: 'Livres 1' }).click()
  await expect(page.getByTestId('floor-1')).toHaveCount(0)
  await page.getByRole('button', { name: 'Todas 2' }).click()
  await page.getByRole('button', { name: 'Liberar Mesa 1' }).click()
  await expect(page.getByTestId('floor-1')).toContainText('Livre')
  // Reservar fica na gaveta da mesa.
  await page.getByTestId('floor-2').getByRole('button', { name: 'Mesa 2' }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Reservar Mesa 2' }).click()
  await expect(page.getByRole('dialog')).toContainText('Reservada')
  expect(errors).toEqual([])
})

test('o cliente entra na fila pelo QR, a mesa é liberada e o celular dele avisa', async ({ page, browser }) => {
  const place = await placeWithTables([['1', 4]])
  await root`update public.spots set hold = 'occupied', hold_since = now() where establishment_id = ${place.id}`
  const [{ queue_code: code }] = await root`select queue_code from public.establishments where id = ${place.id}`
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/mesas/espera`)
  await page.getByRole('button', { name: 'Adicionar cliente' }).click()
  await page.getByLabel('Nome').fill('Grupo grande')
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Mais uma pessoa' }).click()
  await page.getByRole('button', { name: 'Colocar na fila' }).click()
  await expect(page.getByTestId('wait-Grupo grande')).toContainText('6 pessoas')

  const customer = await (await browser.newContext()).newPage()
  await customer.goto(`/espera/${code}`)
  await customer.getByLabel('Nome').fill('Caio')
  await customer.getByLabel('WhatsApp').fill('(73) 98888-0000')
  await customer.getByRole('button', { name: 'Entrar na fila' }).click()
  await expect(customer.getByRole('region', { name: 'Seu lugar na fila' })).toContainText('2')
  // Recarregar não perde o lugar.
  await customer.reload()
  await expect(customer.getByText('Caio, você é o número')).toBeVisible()
  expect(await customer.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

  await page.goto(`/e/${place.id}/mesas`)
  await expect(page.getByText('2 grupos esperando.')).toBeVisible()
  await page.getByRole('button', { name: 'Liberar Mesa 1' }).click()
  await expect(page.getByTestId('floor-1')).toContainText('Caio')
  await expect(customer.getByText('Sua mesa está pronta!')).toBeVisible({ timeout: 20_000 })
  await expect(customer.getByText('Mesa 1 (Areia)')).toBeVisible()
  await customer.getByRole('button', { name: 'Já vi, estou indo' }).click()

  await page.goto(`/e/${place.id}/mesas/espera`)
  await expect(page.getByRole('link', { name: 'Avisar no WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa\.me\/5573988880000\?text=Oi%2C%20Caio/)
  await page.getByRole('button', { name: 'Caio chegou' }).click()
  await expect(page.getByTestId('wait-Caio')).toHaveCount(0)
  await expect(customer.getByText('Bom proveito, Caio!')).toBeVisible({ timeout: 20_000 })
})

test('o dono preenche o perfil e o cliente vê logo, descrição e tempo de preparo', async ({ page, browser }) => {
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  const place = await placeWithTables([['1', 4]])
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/configuracoes`)
  const photo = await page.screenshot({ type: 'png' })
  await page.getByLabel('Arquivo: Logo').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: photo })
  await expect(page.getByRole('img', { name: 'Logo' })).toBeVisible()
  await page.getByLabel('Descrição').fill('Peixe na brasa')
  await page.getByRole('button', { name: 'Salvar' }).click()
  await expect(page.getByRole('status')).toHaveText('Salvo.')

  await page.getByRole('link', { name: 'Fiscal e endereço' }).click()
  await page.getByLabel('CNPJ ou CPF').fill('11222333000180')
  await page.getByRole('button', { name: 'Salvar' }).click()
  await expect(page.getByText('os dígitos finais não batem')).toBeVisible()
  await page.getByLabel('CNPJ ou CPF').fill('11222333000181')
  await page.getByLabel('Endereço').fill('Praia do Sul, km 3')
  await expect(page.getByLabel('CNPJ ou CPF')).toHaveValue('11.222.333/0001-81')
  await page.getByRole('button', { name: 'Salvar' }).click()
  await expect(page.getByRole('status')).toHaveText('Salvo.')

  await page.getByRole('link', { name: 'Operação' }).click()
  await page.getByText('Mostrar tempo de preparo').click()
  await page.getByLabel('Tempo médio em minutos').fill('25')
  await page.getByRole('button', { name: 'Salvar' }).click()
  await expect(page.getByRole('status')).toHaveText('Salvo.')

  const customer = await (await browser.newContext()).newPage()
  await root`insert into public.categories (establishment_id, name) values (${place.id}, 'Bebidas')`
  await root`insert into public.products (establishment_id, category_id, name, price_cents) select ${place.id}, id, 'Água', 500 from public.categories where establishment_id = ${place.id}`
  await openTable(customer, `/q/${place.qr['1']}`)
  await expect(customer.getByText('Peixe na brasa')).toBeVisible()
  await expect(customer.getByText('Preparo de uns 25 minutos')).toBeVisible()
  await expect(customer.getByText('Praia do Sul, km 3')).toBeVisible()
  expect(await customer.getByRole('region', { name: 'Sobre o estabelecimento' }).locator('img').last().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(512)
  await expect(customer.getByText('11.222.333')).toHaveCount(0)
  expect(errors).toEqual([])
})
