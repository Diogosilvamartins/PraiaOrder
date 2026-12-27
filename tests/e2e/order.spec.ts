import { expect, test } from '@playwright/test'
import { newPlace, openCart, openTable, root, sendOrder, signIn } from './helpers'

test('do cardápio ao pedido: o dono monta, o cliente pede sem sinal e não duplica', async ({ page, browser }) => {
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  const place = await newPlace()
  await signIn(page, place.user.username)

  await page.goto(`/e/${place.id}/cardapio`)
  await page.getByRole('button', { name: 'Categorias' }).click()
  await page.getByLabel('Nova categoria').fill('Bebidas')
  await page.getByRole('button', { name: 'Criar categoria' }).click()
  // A gaveta continua aberta e mostra a resposta.
  await expect(page.getByRole('dialog').getByRole('status')).toHaveText('Salvo.')
  await page.getByRole('button', { name: 'Fechar' }).click()
  await page.getByRole('button', { name: 'Novo item' }).click()
  await page.getByLabel('Produto').fill('Água de coco')
  await page.getByLabel('Preço de Venda').fill('8,00')
  await page.getByRole('button', { name: 'Criar produto' }).click()
  const product = page.getByTestId('product-Água de coco')
  await product.getByRole('button', { name: 'Adicionais de Água de coco' }).click()
  await product.getByLabel('Adicional', { exact: true }).fill('Gelo')
  await product.getByLabel('Preço do adicional').fill('1,50')
  await product.getByRole('button', { name: 'Criar adicional' }).click()
  await expect(product.getByRole('button', { name: /Tirar Gelo/ })).toBeVisible()

  await page.goto(`/e/${place.id}/mesas/qr`)
  await page.getByRole('button', { name: 'Novo setor' }).click()
  await page.getByLabel('Nome do setor').fill('Areia')
  await page.getByRole('button', { name: 'Criar setor' }).click()
  await page.getByRole('button', { name: 'Adicionar Mesa' }).click()
  await page.getByLabel('Número').fill('12')
  await page.getByRole('button', { name: 'Criar mesa' }).click()
  await expect(page.getByAltText('QR de Mesa 12')).toBeVisible()
  expect(errors).toEqual([])
  const url = await page.getByTestId('spot-12').getByRole('link').getAttribute('href')

  // O cliente é outro aparelho, sem nenhum cookie da equipe.
  const context = await browser.newContext()
  const customer = await context.newPage()
  await customer.goto(url!)
  await expect(customer).toHaveURL(/\/mesa$/)
  await expect(customer.getByText('Mesa 12 (Areia)')).toBeVisible()
  // Antes do cardápio, nome e WhatsApp.
  await expect(customer.getByRole('button', { name: 'Adicionar Água de coco' })).toHaveCount(0)
  await customer.getByLabel('Nome').fill('Ana Souza')
  await customer.getByLabel('WhatsApp').fill('9999-0000')
  await customer.getByRole('button', { name: 'Ver o cardápio' }).click()
  await expect(customer.getByText('Confira o nome e o WhatsApp com DDD')).toBeVisible()
  await expect(customer.getByLabel('Nome')).toHaveValue('Ana Souza')
  await customer.getByLabel('WhatsApp').fill('73 99999-0000')
  await customer.getByRole('button', { name: 'Ver o cardápio' }).click()
  // Em outra mesa, no mesmo aparelho, já vem preenchido.
  await expect(customer.getByRole('searchbox', { name: 'Buscar no cardápio' })).toBeVisible()
  const token = await context.cookies()
  await context.clearCookies()
  await customer.goto(url!)
  await expect(customer.getByLabel('WhatsApp')).toHaveValue('73 99999-0000')
  await context.addCookies(token)
  await customer.goto('/mesa')
  const cookie = (await context.cookies()).find((c) => c.name === 'praia_mesa')!
  expect([cookie.httpOnly, cookie.sameSite]).toEqual([true, 'Lax'])

  await customer.getByLabel(/Gelo/).check()
  await customer.getByRole('button', { name: 'Adicionar Água de coco' }).click()
  await customer.getByRole('button', { name: 'Mais um Água de coco' }).click()
  const bar = customer.getByRole('button', { name: '2 itens R$ 19,00' })
  await expect(bar).toBeVisible()
  await customer.reload()
  // Sem sinal, recarregar a mesa ainda mostra o cardápio e o carrinho guardados no aparelho.
  await expect.poll(() => customer.evaluate(async () => !!(await caches.match('/mesa')))).toBe(true)
  await context.setOffline(true)
  // A própria tela pode recarregar sozinha quando a atualização dela falha sem sinal, e isso interrompe
  // o recarregar do teste. Nos dois casos o que vale é o cardápio continuar aparecendo.
  await expect(async () => {
    await customer.reload()
    await expect(bar).toBeVisible()
  }).toPass({ timeout: 20_000 })
  await context.setOffline(false)
  await bar.click()

  // O pedido chega ao servidor, mas a resposta se perde no caminho.
  let lost = true
  await customer.route('**/mesa/pedido', async (route) => {
    if (route.request().method() !== 'POST' || !lost) return route.continue()
    lost = false
    await route.fetch()
    await route.abort('internetdisconnected')
  })
  await customer.getByRole('button', { name: 'Enviar pedido' }).click()
  await expect(customer.getByRole('status', { name: 'Situação do envio' })).toContainText('Sem resposta')
  await customer.getByRole('button', { name: 'Tentar de novo' }).click()
  await expect(customer.getByText('Pedido 1 recebido.')).toBeVisible()
  await expect(customer.getByText('Pedido 1: Aguardando confirmação')).toBeAttached()
  const [count] = await root`select count(*)::int as n from public.orders where establishment_id = ${place.id}`
  expect(count.n).toBe(1)

  await page.goto(`/e/${place.id}/pedidos`)
  const order = page.getByTestId('ticket-1')
  await expect(order).toContainText('2x Água de coco (Gelo)')
  await order.getByRole('button', { name: 'Ver o pedido 1' }).click()
  const detail = page.getByRole('dialog', { name: 'Pedido 1' })
  await expect(detail).toContainText('2x Água de coco (Gelo)')
  await expect(detail).toContainText('R$ 19,00')
  await expect(detail.getByRole('link', { name: 'Chamar Ana Souza no WhatsApp' })).toHaveAttribute('href', 'https://wa.me/5573999990000')
  await detail.getByRole('button', { name: 'Fechar' }).click()
  await expect(order).toBeVisible()
  await context.close()
})

test('QR que não vale avisa o cliente, sem pedir login', async ({ page }) => {
  await page.goto(`/q/${'0'.repeat(64)}`)
  await expect(page.getByRole('heading', { name: 'Leia o QR de novo' })).toBeVisible()
})

test('envio preso não trava a nova tentativa, o carrinho fica travado e item em falta é apontado', async ({ page }) => {
  test.setTimeout(60_000)
  const place = await newPlace()
  const [category] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'Bebidas') returning id`
  await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${place.id}, ${category.id}, 'Suco', 900), (${place.id}, ${category.id}, 'Mate', 600)`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${place.id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${place.id}, ${sector.id}, 'table', '3') returning qr_token`
  await openTable(page, `/q/${spot.qr_token}`)
  await page.getByRole('button', { name: 'Adicionar Suco' }).click()
  await page.getByRole('button', { name: 'Mais um Suco' }).click()
  const cart = await openCart(page)

  let hold = true
  await page.route('**/mesa/pedido', (route) => {
    if (!hold) return route.continue()
    hold = false // o primeiro envio nunca recebe resposta
  })
  await cart.getByRole('button', { name: 'Enviar pedido' }).click()
  await expect(page.getByRole('button', { name: 'Tentar de novo' })).toBeVisible({ timeout: 25_000 })
  await expect(cart.getByRole('button', { name: 'Mais um Suco' })).toBeDisabled()
  await cart.getByRole('button', { name: 'Fechar' }).click()
  await expect(page.getByRole('button', { name: 'Adicionar Mate' })).toBeDisabled()
  await root`update public.products set available = false where establishment_id = ${place.id} and name = 'Suco'`
  await openCart(page)
  await page.getByRole('button', { name: 'Tentar de novo' }).click()
  await expect(cart.getByText('Um item saiu do cardápio')).toBeVisible()
  await expect(cart.getByText('Item indisponível')).toBeVisible()
  await cart.getByRole('button', { name: 'Tirar Item indisponível do carrinho' }).click()
  await expect(cart.getByText('Seu carrinho está vazio.')).toBeVisible()
  await cart.getByRole('button', { name: 'Fechar' }).click()
  await page.getByRole('button', { name: 'Adicionar Mate' }).click()
  await sendOrder(page)
})
