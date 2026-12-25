import { expect, test } from '@playwright/test'
import { newPlace, root, signIn } from './helpers'

test('do cardápio ao pedido: o dono monta, o cliente pede sem sinal e não duplica', async ({ page, browser }) => {
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  const place = await newPlace()
  await signIn(page, place.user.username)

  await page.goto(`/e/${place.id}/cardapio`)
  await page.getByLabel('Nova categoria').fill('Bebidas')
  await page.getByRole('button', { name: 'Criar categoria' }).click()
  await page.getByText('Novo produto em Bebidas').click()
  await page.getByLabel('Produto').fill('Água de coco')
  await page.getByLabel('Preço').fill('8,00')
  await page.getByRole('button', { name: 'Criar produto' }).click()
  const product = page.getByTestId('product-Água de coco')
  await product.getByText('Editar e adicionais').click()
  await product.getByLabel('Adicional', { exact: true }).fill('Gelo')
  await product.getByLabel('Preço do adicional').fill('1,50')
  await product.getByRole('button', { name: 'Criar adicional' }).click()

  await page.goto(`/e/${place.id}/mesas`)
  await page.getByLabel('Novo setor').fill('Areia')
  await page.getByRole('button', { name: 'Criar setor' }).click()
  await page.getByText('Novo local em Areia').click()
  await page.getByLabel('Número').fill('12')
  await page.getByRole('button', { name: 'Criar local' }).click()
  await expect(page.getByAltText('QR de Guarda-sol 12')).toBeVisible()
  expect(errors).toEqual([])
  const url = await page.getByTestId('spot-12').getByRole('link').getAttribute('href')

  // O cliente é outro aparelho, sem nenhum cookie da equipe.
  const context = await browser.newContext()
  const customer = await context.newPage()
  await customer.goto(url!)
  await expect(customer).toHaveURL(/\/mesa$/)
  await expect(customer.getByText('Guarda-sol 12 (Areia)')).toBeVisible()
  const cookie = (await context.cookies()).find((c) => c.name === 'praia_mesa')!
  expect([cookie.httpOnly, cookie.sameSite]).toEqual([true, 'Lax'])

  await customer.getByLabel(/Gelo/).check()
  await customer.getByRole('button', { name: 'Adicionar Água de coco' }).click()
  await customer.getByRole('button', { name: 'Mais um Água de coco' }).click()
  await expect(customer.getByText('Total: R$ 19,00')).toBeVisible()
  await customer.reload()
  await expect(customer.getByText('Total: R$ 19,00')).toBeVisible()

  // O pedido chega ao servidor, mas a resposta se perde no caminho.
  let lost = true
  await customer.route('**/mesa', async (route) => {
    if (route.request().method() !== 'POST' || !lost) return route.continue()
    lost = false
    await route.fetch()
    await route.abort('internetdisconnected')
  })
  await customer.getByRole('button', { name: 'Enviar pedido' }).click()
  await expect(customer.getByRole('status', { name: 'Situação do envio' })).toContainText('Sem resposta')
  await customer.getByRole('button', { name: 'Tentar de novo' }).click()
  await expect(customer.getByText('Pedido 1 recebido.')).toBeVisible()
  await expect(customer.getByText('Pedido 1: Aguardando confirmação')).toBeVisible()
  const [count] = await root`select count(*)::int as n from public.orders where establishment_id = ${place.id}`
  expect(count.n).toBe(1)

  await page.goto(`/e/${place.id}/pedidos`)
  const order = page.getByTestId('order-1')
  await expect(order).toContainText('2x Água de coco (Gelo)')
  await expect(order).toContainText('R$ 19,00')
  await context.close()
})

test('QR que não vale avisa o cliente, sem pedir login', async ({ page }) => {
  await page.goto(`/q/${'0'.repeat(64)}`)
  await expect(page.getByRole('heading', { name: 'Leia o QR de novo' })).toBeVisible()
})
