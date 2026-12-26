import { expect, test, type Browser, type Page } from '@playwright/test'
import { addStaff, newPlace, root, signIn } from './helpers'

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` })
}
async function menu() {
  const place = await newPlace()
  const [food] = await root`insert into public.categories (establishment_id, name, emoji, position) values (${place.id}, 'Petiscos', '🍤', 1) returning id`
  const [drink] = await root`insert into public.categories (establishment_id, name, emoji, position) values (${place.id}, 'Bebidas', '🥥', 2) returning id`
  await root`insert into public.products (establishment_id, category_id, name, price_cents, station, asks_doneness) values
    (${place.id}, ${food.id}, 'Isca', 4000, 'kitchen', false), (${place.id}, ${food.id}, 'Picanha', 9000, 'kitchen', true), (${place.id}, ${drink.id}, 'Água de coco', 1000, 'bar', false)`
  return place
}
const phone = async (browser: Browser) => (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage()

test('o garçom lança o pedido de quem não usa o celular, sem receber', async ({ browser }) => {
  const place = await menu()
  await root`update public.establishments set service_percent = 10 where id = ${place.id}`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${place.id}, 'Areia') returning id`
  await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${place.id}, ${sector.id}, 'table', '4')`
  const page = await phone(browser)
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('ERR_FAILED')) errors.push(m.text()) })
  await signIn(page, (await addStaff(place.id, 'waiter')).username)
  await page.goto(`/e/${place.id}/mesas`)
  await page.getByTestId('floor-4').getByRole('button', { name: 'Mesa 4' }).first().click()
  await shot(page, 'garcom-mesa')
  await page.getByRole('link', { name: 'Lançar pedido' }).click()
  await expect(page.getByRole('heading', { name: 'Mesa 4', level: 1 })).toBeVisible()
  await page.getByRole('searchbox', { name: 'Buscar produto' }).fill('agua')
  await expect(page.getByRole('button', { name: 'Adicionar Isca' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Adicionar Água de coco' }).click()
  await page.getByRole('searchbox', { name: 'Buscar produto' }).fill('')
  await page.getByRole('button', { name: 'Adicionar Picanha' }).click()
  await shot(page, 'garcom-cardapio')
  const order = page.getByRole('region', { name: 'Pedido' })
  await order.getByRole('button', { name: 'Mal passada' }).click()
  await expect(order.getByRole('button', { name: /gelo|açúcar|limão/i })).toHaveCount(0)
  await order.getByRole('textbox', { name: 'Observação (opcional)' }).fill('Sem gelo')
  await expect(order.getByText('R$ 110,00')).toBeVisible()
  await expect(order.getByRole('group', { name: 'Forma de pagamento' })).toHaveCount(0)
  await expect(order.getByText(/Caixa fechado/)).toHaveCount(0)
  await order.scrollIntoViewIfNeeded()
  await shot(page, 'garcom-pedido')
  // A resposta se perde: repetir não lança duas vezes.
  await page.route('**/pdv/acao', async (route) => { await route.fetch(); await route.abort() }, { times: 1 })
  await order.getByRole('button', { name: 'Enviar pedido' }).click()
  await order.getByRole('button', { name: 'Tentar de novo' }).click()
  await expect(order.getByText('Pedido 1 lançado na comanda de Mesa 4 (Areia).')).toBeVisible()
  await order.getByRole('link', { name: 'Voltar às mesas' }).click()
  await expect(page.getByTestId('floor-4')).toContainText('R$ 110,00')
  const items = await root`select i.product_name, i.doneness, o.note, o.status from public.order_items i join public.orders o on o.id = i.order_id where o.establishment_id = ${place.id} order by i.unit_price_cents desc`
  expect(items.map((i) => ({ ...i }))).toEqual([
    { product_name: 'Picanha', doneness: 'Mal passada', note: 'Sem gelo', status: 'preparing' },
    { product_name: 'Água de coco', doneness: null, note: 'Sem gelo', status: 'preparing' },
  ])
  expect(errors).toEqual([])
})

test('o dono divulga o cardápio, que sem delivery só mostra os itens, e vê os pedidos recentes', async ({ browser, page }) => {
  const place = await menu()
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}`)
  await expect(page.getByRole('heading', { name: 'Pedidos recentes' })).toBeVisible()
  await expect(page.getByAltText('QR do cardápio')).toBeVisible()
  await shot(page, 'inicio')
  const url = await page.getByRole('link', { name: /\/delivery\// }).getAttribute('href')
  const visitor = await phone(browser)
  await visitor.goto(new URL(url!).pathname)
  await expect(visitor.getByText('Este cardápio é só para consulta.')).toBeVisible()
  await expect(visitor.getByRole('heading', { name: 'Picanha' })).toBeVisible()
  await expect(visitor.getByRole('button', { name: /Adicionar|carrinho/ })).toHaveCount(0)
  await visitor.getByRole('button', { name: 'Bebidas' }).click()
  await expect(visitor.getByRole('heading', { name: 'Picanha' })).toHaveCount(0)
  await visitor.getByRole('searchbox', { name: 'Buscar no cardápio' }).fill('picanha')
  await expect(visitor.getByRole('heading', { name: 'Picanha' })).toBeVisible()
  await shot(visitor, 'cardapio-digital')
})
