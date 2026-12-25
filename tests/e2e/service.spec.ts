import { expect, test, type Browser } from '@playwright/test'
import { addStaff, newPlace, root, signIn } from './helpers'

async function setup(browser: Browser) {
  const place = await newPlace()
  const [category] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'x') returning id`
  await root`insert into public.products (establishment_id, category_id, name, price_cents, station) values
    (${place.id}, ${category.id}, 'Isca', 4000, 'kitchen'), (${place.id}, ${category.id}, 'Mate', 600, 'bar')`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${place.id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${place.id}, ${sector.id}, 'table', '3') returning qr_token`
  const screen = async (role: 'waiter' | 'kitchen' | 'bar') => {
    const page = await (await browser.newContext()).newPage()
    await signIn(page, (await addStaff(place.id, role)).username)
    // Sem clicar em nada: cada perfil já cai na própria tela.
    await page.goto('/')
    await expect(page).toHaveURL(new RegExp(`/e/${place.id}/${{ waiter: 'pedidos', kitchen: 'cozinha', bar: 'bar' }[role]}$`))
    return page
  }
  const customer = await (await browser.newContext()).newPage()
  await customer.goto(`/q/${spot.qr_token}`)
  return { place, customer, screen }
}

test('pedido e chamada chegam sozinhos ao garçom, passam pela cozinha e pelo bar e voltam ao cliente', async ({ browser }) => {
  test.setTimeout(120_000)
  const { customer, screen } = await setup(browser)
  const waiter = await screen('waiter')
  const kitchen = await screen('kitchen')
  const bar = await screen('bar')
  const errors: string[] = []
  for (const page of [customer, waiter, kitchen, bar]) page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await waiter.getByRole('heading', { level: 1 }).click()
  await expect(waiter.getByText('Som ligado')).toBeVisible()
  await customer.getByRole('button', { name: 'Adicionar Isca' }).click()
  await customer.getByRole('button', { name: 'Desfazer Isca' }).click()
  await expect(customer.getByText('Nada no carrinho ainda.')).toBeVisible()

  await customer.getByRole('button', { name: 'Adicionar Isca' }).click()
  await customer.getByRole('button', { name: 'Adicionar Mate' }).click()
  await customer.getByRole('button', { name: 'Sem gelo' }).click()
  await expect(customer.getByRole('textbox', { name: 'Observação' })).toHaveValue('Sem gelo')
  await customer.getByRole('button', { name: 'Enviar pedido' }).click()
  await customer.getByRole('button', { name: 'Chamar garçom' }).click()
  await expect(customer.getByRole('button', { name: 'Garçom chamado' })).toBeDisabled()

  // Sem ninguém recarregar: a consulta periódica traz o pedido e a chamada.
  await expect(waiter.getByText('Mesa 3 (Areia) está chamando')).toBeVisible({ timeout: 20_000 })
  await waiter.getByRole('button', { name: 'Atendido' }).click()
  await expect(waiter.getByText('está chamando')).toHaveCount(0)
  await expect(kitchen.getByTestId('ticket-1')).toHaveCount(0)
  await waiter.getByRole('button', { name: 'Aprovar o pedido 1' }).click()

  const ticket = kitchen.getByTestId('ticket-1')
  await expect(ticket).toContainText('1x Isca', { timeout: 20_000 })
  await expect(ticket).not.toContainText('Mate')
  await ticket.getByRole('button', { name: 'Começar o pedido 1' }).click()
  await expect(ticket).toContainText('Em preparo')
  await bar.getByRole('button', { name: 'Pedido 1 pronto' }).click({ timeout: 20_000 })
  await expect(bar.getByTestId('ticket-1')).toHaveCount(0)
  await waiter.getByRole('button', { name: 'Entreguei os itens do bar' }).click({ timeout: 20_000 })
  await ticket.getByRole('button', { name: 'Pedido 1 pronto' }).click()
  await waiter.getByRole('button', { name: 'Entreguei os itens da cozinha' }).click({ timeout: 20_000 })
  await expect(waiter.getByTestId('order-1')).toContainText('Entregue')
  await expect(customer.getByText('Pedido 1: Entregue')).toBeAttached({ timeout: 20_000 })
  await expect(customer.getByRole('button', { name: 'Chamar garçom' })).toBeEnabled()
  expect(errors).toEqual([])
})

test('sem resposta o botão deixa tentar de novo, e quem não é da equipe não decide nada', async ({ browser, request }) => {
  const { place, customer, screen } = await setup(browser)
  await customer.getByRole('button', { name: 'Adicionar Mate' }).click()
  await customer.getByRole('button', { name: 'Enviar pedido' }).click()
  await expect(customer.getByText('Pedido 1 recebido.')).toBeVisible()
  const waiter = await screen('waiter')
  await waiter.route('**/acao', (route) => route.abort('internetdisconnected'))
  await waiter.getByRole('button', { name: 'Aprovar o pedido 1' }).click()
  await expect(waiter.getByText('Sem resposta. Toque de novo.')).toBeVisible()
  await waiter.unroute('**/acao')
  await waiter.getByRole('button', { name: 'Aprovar o pedido 1' }).click()
  await expect(waiter.getByTestId('order-1')).toContainText('Confirmado')

  const [order] = await root`select id from public.orders where establishment_id = ${place.id}`
  const body = { kind: 'cancel', id: order.id }
  const anonymous = await request.post(`/e/${place.id}/acao`, { data: body, headers: { Origin: 'http://localhost:3000' }, maxRedirects: 0 })
  expect(anonymous.status()).not.toBe(200)
  const forged = await waiter.request.post(`/e/${place.id}/acao`, { data: body, headers: { Origin: 'https://outro.site' } })
  expect(forged.status()).toBe(403)
  const notAllowed = await waiter.request.post(`/e/${place.id}/acao`, { data: body, headers: { Origin: 'http://localhost:3000' } })
  expect(await notAllowed.json()).toEqual({ result: 'forbidden' })
  const [after] = await root`select status from public.orders where id = ${order.id}`
  expect(after.status).toBe('approved')
})
