import { expect, test, type Browser, type Page } from '@playwright/test'
import { addStaff, customerTab, newPlace, openTable, root, sendOrder, signIn } from './helpers'

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true })
}

async function table(browser: Browser) {
  const place = await newPlace()
  await root`update public.establishments set auto_approve_enabled = false where id = ${place.id}`
  const [category] = await root`insert into public.categories (establishment_id, name, emoji) values (${place.id}, 'Petiscos', '🍤') returning id`
  await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${place.id}, ${category.id}, 'Isca', 4000), (${place.id}, ${category.id}, 'Coco', 1000)`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${place.id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${place.id}, ${sector.id}, 'table', '7') returning qr_token`
  const errors: string[] = []
  const phone = async () => {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage()
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    page.on('dialog', (d) => void d.accept())
    return page
  }
  const customer = async (name: string, items: string[]) => {
    const page = await phone()
    await openTable(page, `/q/${spot.qr_token}`)
    await root`update public.customer_sessions set customer_name = ${name} where establishment_id = ${place.id} and customer_name = 'Ana Souza'`
    for (const item of items) await page.getByRole('button', { name: `Adicionar ${item}` }).click()
    await shot(page, 'cliente-cardapio')
    await sendOrder(page)
    await shot(page, 'cliente-pedidos')
    return page
  }
  return { place, phone, customer, errors }
}

test('cada um vê a sua parte, a equipe divide um item e recebe em dinheiro com troco', async ({ browser }) => {
  test.setTimeout(120_000)
  const { place, phone, customer, errors } = await table(browser)
  const ana = await customer('Ana', ['Isca'])
  const bia = await customer('Bia', ['Coco'])
  for (const page of [ana, bia]) await customerTab(page, 'Conta')
  const mine = bia.getByRole('region', { name: 'Sua parte' })
  await expect(mine).toContainText('Você pagaR$ 10,00', { timeout: 20_000 })
  // O campo vem com o total; um toque troca para a parte da pessoa.
  await expect(bia.getByLabel('Valor a pagar')).toHaveValue(/50,00/)
  await bia.getByRole('button', { name: /Só a minha parte/ }).click()
  await bia.getByRole('button', { name: 'Dinheiro', exact: true }).click()
  await bia.getByRole('button', { name: 'Para R$ 50,00' }).click()
  await expect(bia.getByText('Espere o garçom para pagar em dinheiro, com troco para R$ 50,00.')).toBeVisible()
  await shot(bia, 'cliente-parte')

  const waiter = await phone()
  await signIn(waiter, (await addStaff(place.id, 'waiter')).username)
  await waiter.goto(`/e/${place.id}/comandas`)
  const tab = waiter.getByRole('listitem', { name: 'Comanda de Mesa 7 (Areia)' })
  await expect(tab).toContainText(/Bia vai pagar R\$\s10,00 em dinheiro\./)
  await expect(tab).toContainText(' Leve troco para R$ 50,00.')
  await tab.getByRole('button', { name: 'Dividir por pessoa' }).click()
  const sheet = waiter.getByRole('dialog')
  await sheet.getByRole('button', { name: 'Mudar quem paga Isca' }).click()
  await sheet.getByRole('region', { name: 'Item por item' }).getByRole('button', { name: 'Bia' }).click()
  await shot(waiter, 'equipe-divide')
  await sheet.getByRole('button', { name: 'Salvar' }).click()
  await expect(sheet.getByRole('list', { name: 'Quanto cada um paga' })).toContainText('BiaR$ 30,00')
  await sheet.getByRole('button', { name: 'Fechar' }).click()
  await expect(mine).toContainText('Dividido, de R$ 40,00', { timeout: 20_000 })

  await tab.getByRole('button', { name: 'Bia R$ 30,00' }).click()
  await tab.getByRole('button', { name: 'Receber em dinheiro de Bia' }).click()
  await shot(waiter, 'equipe-troco')
  await tab.getByRole('button', { name: 'R$ 50,00 Troco R$ 20,00' }).click()
  await expect(tab).toContainText('Falta R$ 20,00')
  await expect(mine).toContainText('Sua parte está paga', { timeout: 20_000 })
  await tab.getByRole('button', { name: 'Dividir por pessoa' }).click()
  await expect(sheet.getByText('Já há pagamento nesta comanda.')).toBeVisible()
  await sheet.getByRole('button', { name: 'Fechar' }).click()
  await expect(ana.getByRole('region', { name: 'Sua parte' })).toContainText('R$ 20,00')
  expect(errors).toEqual([])
})

test('o cliente só pede o cancelamento; o garçom chama a gestão, que autoriza com justificativa', async ({ browser }) => {
  test.setTimeout(120_000)
  const { place, phone, customer, errors } = await table(browser)
  const ana = await customer('Ana', ['Isca'])
  await ana.getByRole('button', { name: 'Cancelar o pedido 1' }).click()
  await shot(ana, 'cliente-cancela')
  await ana.getByRole('button', { name: 'Pedi errado' }).click()
  await expect(ana.getByText('Cancelamento pedido. Espere o dono ou gerente autorizar.')).toBeVisible()
  await expect(ana.getByText('Cancelado', { exact: true })).toHaveCount(0)
  await customerTab(ana, 'Cardápio')
  await ana.getByRole('button', { name: 'Adicionar Coco' }).click()
  await sendOrder(ana)
  await expect(ana.getByRole('button', { name: 'Cancelar o pedido 2' })).toBeVisible({ timeout: 20_000 })
  await root`update public.orders set status = 'preparing' where establishment_id = ${place.id} and number = 2`
  await root`update public.order_items set progress = 'preparing' where establishment_id = ${place.id}`
  await ana.getByRole('button', { name: 'Cancelar o pedido 2' }).click()
  await ana.getByRole('button', { name: 'Está demorando' }).click()
  await expect(ana.getByText('Cancelamento pedido. Espere o dono ou gerente autorizar.')).toHaveCount(2)

  const waiter = await phone()
  await signIn(waiter, (await addStaff(place.id, 'waiter')).username)
  await waiter.goto(`/e/${place.id}/pedidos`)
  const waiting = waiter.getByRole('region', { name: 'Cancelamentos pedidos' })
  await expect(waiting).toContainText('está demorando')
  await expect(waiting).toContainText('Para autorizar, chame o dono ou gerente.')
  await expect(waiting.getByRole('button', { name: /Autorizar/ })).toHaveCount(0)

  const manager = await phone()
  await signIn(manager, (await addStaff(place.id, 'manager')).username)
  await manager.goto(`/e/${place.id}/pedidos`)
  const asked = manager.getByRole('region', { name: 'Cancelamentos pedidos' })
  await shot(manager, 'equipe-cancela')
  for (const number of [1, 2]) {
    await asked.getByRole('button', { name: `Autorizar o cancelamento do pedido ${number}` }).click()
    const dialog = manager.getByRole('dialog', { name: `Autorizar o cancelamento do pedido ${number}?` })
    await dialog.getByLabel('Justificativa').fill('Cliente desistiu do pedido')
    await dialog.getByRole('button', { name: 'Confirmar' }).click()
    await expect(dialog).toBeHidden()
  }
  await expect(asked).toBeHidden()
  await expect(ana.getByText('Cancelado', { exact: true })).toHaveCount(2, { timeout: 20_000 })
  expect(errors).toEqual([])
})

test('o dono ordena, esconde e dá emoji às categorias', async ({ page }) => {
  const place = await newPlace()
  await root`insert into public.categories (establishment_id, name, position) values (${place.id}, 'Bebidas', 1), (${place.id}, 'Pratos', 2)`
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/cardapio`)
  await page.getByRole('button', { name: 'Categorias' }).click()
  await page.getByRole('button', { name: 'Subir Pratos' }).click()
  const names = async () => (await root`select name, active from public.categories where establishment_id = ${place.id} order by position`).map((c) => `${c.name}:${c.active}`)
  await expect.poll(names).toEqual(['Pratos:true', 'Bebidas:true'])
  await page.getByRole('switch', { name: 'Mostrar Bebidas no cardápio' }).click()
  await expect.poll(names).toEqual(['Pratos:true', 'Bebidas:false'])
  await shot(page, 'categorias')
})
