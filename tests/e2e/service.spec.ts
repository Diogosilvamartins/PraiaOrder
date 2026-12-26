import { expect, test, type Browser } from '@playwright/test'
import { addStaff, newPlace, openCart, openTable, root, sendOrder, signIn } from './helpers'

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
    await expect(page).toHaveURL(new RegExp(`/e/${place.id}/pedidos$`))
    return page
  }
  const customer = await (await browser.newContext()).newPage()
  await openTable(customer, `/q/${spot.qr_token}`)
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
  await customer.getByRole('button', { name: 'Tirar um Isca' }).click()
  await expect(customer.getByRole('button', { name: /^\d+ ite/ })).toHaveCount(0)

  await customer.getByRole('button', { name: 'Adicionar Isca' }).click()
  await customer.getByRole('button', { name: 'Adicionar Mate' }).click()
  const cart = await openCart(customer)
  const drinks = customer.getByRole('group', { name: 'Bebidas' })
  await expect(drinks.getByRole('button')).toHaveText(['Sem gelo', 'Sem açúcar', 'Gelo', 'Limão'])
  await drinks.getByRole('button', { name: 'Gelo', exact: true }).click()
  // Tirar a última bebida leva junto a observação dela.
  await cart.getByRole('button', { name: 'Menos um Mate' }).click()
  await expect(drinks).toHaveCount(0)
  await expect(customer.getByRole('textbox', { name: 'Observação' })).toHaveValue('')
  await cart.getByRole('button', { name: 'Fechar' }).click()
  await customer.getByRole('button', { name: 'Adicionar Mate' }).click()
  await openCart(customer)
  await drinks.getByRole('button', { name: 'Gelo', exact: true }).click()
  await drinks.getByRole('button', { name: 'Sem gelo' }).click()
  await expect(customer.getByRole('textbox', { name: 'Observação' })).toHaveValue('Sem gelo')
  await cart.getByRole('button', { name: 'Enviar pedido' }).click()
  await customer.getByRole('button', { name: 'Chamar garçom' }).click()
  // Chamou sem querer: desfaz e chama de novo.
  await customer.getByRole('button', { name: 'Cancelar', exact: true }).click()
  await customer.getByRole('button', { name: 'Chamar garçom' }).click()
  await expect(customer.getByText('Garçom a caminho')).toBeVisible()

  // Sem ninguém recarregar: a consulta periódica traz o pedido e a chamada.
  await expect(waiter.getByText('Mesa 3 (Areia) está chamando')).toBeVisible({ timeout: 20_000 })
  await waiter.getByRole('button', { name: 'Atendido' }).click()
  await expect(waiter.getByText('está chamando')).toHaveCount(0)
  await expect(kitchen.getByTestId('ticket-1')).toContainText('1x Isca')
  await waiter.getByRole('button', { name: 'Preparar: pedido 1' }).click()

  const ticket = kitchen.getByRole('region', { name: 'Preparando' }).getByTestId('ticket-1-kitchen')
  await expect(ticket).toContainText('1x Isca', { timeout: 20_000 })
  await expect(ticket).not.toContainText('Mate')
  await bar.getByRole('button', { name: 'Pronto: pedido 1, Bar' }).click({ timeout: 20_000 })
  // Um toque errado volta com um toque.
  await bar.getByRole('button', { name: 'Voltar o pedido 1, Bar para Preparando' }).click()
  await bar.getByRole('button', { name: 'Pronto: pedido 1, Bar' }).click()
  await waiter.getByRole('button', { name: 'Entregue: pedido 1, Bar' }).click({ timeout: 20_000 })
  await ticket.getByRole('button', { name: 'Pronto: pedido 1, Cozinha' }).click()
  await expect(customer.getByText('Pedido 1 está pronto!')).toBeVisible({ timeout: 20_000 })
  await waiter.getByRole('button', { name: 'Entregue: pedido 1, Cozinha' }).click({ timeout: 20_000 })
  await waiter.getByTestId('done-1').getByRole('button').click()
  const cook = waiter.getByRole('dialog', { name: 'Pedido 1' }).getByRole('region', { name: 'Cozinha' })
  await expect(cook).toContainText(/Cozinheiro\s*u\.[0-9a-f]{8}/)
  await expect(cook).toContainText(/Foi entregue\s*\d\d:\d\d/)
  await expect(cook).not.toContainText('Ponto da carne')
  await expect(customer.getByText('Pedido 1: Entregue')).toBeAttached({ timeout: 20_000 })
  await expect(customer.getByRole('button', { name: 'Chamar garçom' })).toBeEnabled()
  expect(errors).toEqual([])
})

test('sem resposta o botão deixa tentar de novo, e quem não é da equipe não decide nada', async ({ browser, request }) => {
  const { place, customer, screen } = await setup(browser)
  await customer.getByRole('button', { name: 'Adicionar Mate' }).click()
  await sendOrder(customer)
  const waiter = await screen('waiter')
  await waiter.route('**/acao', (route) => route.abort('internetdisconnected'))
  await waiter.getByRole('button', { name: 'Preparar: pedido 1' }).click()
  await expect(waiter.getByText('Sem resposta. Toque de novo.')).toBeVisible()
  await waiter.unroute('**/acao')
  await waiter.getByRole('button', { name: 'Preparar: pedido 1' }).click()
  await expect(waiter.getByRole('region', { name: 'Preparando' }).getByTestId('ticket-1-bar')).toBeVisible()

  const [order] = await root`select id from public.orders where establishment_id = ${place.id}`
  const body = { kind: 'cancel', id: order.id }
  const anonymous = await request.post(`/e/${place.id}/acao`, { data: body, headers: { Origin: 'http://localhost:3000' }, maxRedirects: 0 })
  expect(anonymous.status()).not.toBe(200)
  const forged = await waiter.request.post(`/e/${place.id}/acao`, { data: body, headers: { Origin: 'https://outro.site' } })
  expect(forged.status()).toBe(403)
  const notAllowed = await waiter.request.post(`/e/${place.id}/acao`, { data: body, headers: { Origin: 'http://localhost:3000' } })
  expect(await notAllowed.json()).toEqual({ result: 'forbidden' })
  const [after] = await root`select status from public.orders where id = ${order.id}`
  expect(after.status).toBe('preparing')
})
