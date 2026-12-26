import { expect, test } from '@playwright/test'
import { addStaff, customerTab, newPlace, openTable, root, sendOrder, signIn } from './helpers'

test('o cliente pede a conta, o caixa recebe em duas partes e o dono reabre', async ({ browser }) => {
  test.setTimeout(120_000)
  const place = await newPlace()
  await root`update public.establishments set service_percent = 10 where id = ${place.id}`
  const [category] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'x') returning id`
  await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${place.id}, ${category.id}, 'Isca', 4000)`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${place.id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${place.id}, ${sector.id}, 'table', '7') returning qr_token`
  const open = async () => (await browser.newContext()).newPage()
  const [customer, cashier, owner] = [await open(), await open(), await open()]
  const errors: string[] = []
  for (const page of [customer, cashier]) {
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    page.on('dialog', (d) => void d.accept())
  }
  owner.on('dialog', (d) => void d.accept())

  await openTable(customer, `/q/${spot.qr_token}`)
  await customer.getByRole('button', { name: 'Adicionar Isca' }).click()
  await sendOrder(customer)
  await customer.getByRole('button', { name: 'Fechar conta R$ 44,00' }).click({ timeout: 20_000 })
  // Com o pagamento pelo cliente desligado, ele só pede a conta.
  await root`update public.establishments set customer_pays = false where id = ${place.id}`
  await customer.reload()
  await customerTab(customer, 'Conta')
  const bill = customer.getByRole('region', { name: 'Sua conta' })
  await expect(bill).toContainText('R$ 44,00', { timeout: 20_000 })
  await bill.getByRole('button', { name: 'Pedir a conta' }).click()
  await expect(bill.getByRole('button', { name: 'Conta pedida' })).toBeDisabled()
  await expect(bill.getByRole('button', { name: 'Dinheiro', exact: true })).toHaveCount(0)

  await signIn(cashier, (await addStaff(place.id, 'cashier')).username)
  await cashier.goto('/')
  await expect(cashier).toHaveURL(new RegExp(`/e/${place.id}/comandas$`))
  const tab = cashier.getByRole('listitem', { name: 'Comanda de Mesa 7 (Areia)' })
  await expect(tab).toContainText('Pediu a conta')
  await tab.getByRole('button', { name: 'Metade' }).click()
  await tab.getByRole('button', { name: 'Receber em pix de Mesa 7 (Areia)' }).click()
  await expect(tab).toContainText('Falta R$ 22,00')
  await tab.getByRole('button', { name: 'Receber em dinheiro de Mesa 7 (Areia)' }).click()
  await tab.getByRole('button', { name: 'R$ 22,00 Sem troco' }).click()
  await expect(cashier.getByText('Nenhuma comanda aberta')).toBeVisible()
  // Conta paga encerra a sessão da mesa e agradece.
  await expect(customer.getByRole('heading', { name: 'Conta paga' })).toBeVisible({ timeout: 20_000 })
  const receipt = customer.getByRole('region', { name: 'Cupom' })
  await expect(receipt).toContainText('Documento não fiscal')
  await expect(receipt).toContainText('Pago em Pix')
  await expect(receipt).toContainText('Pago em Dinheiro')
  await expect(receipt.getByRole('list', { name: 'Itens' }).getByRole('listitem').first()).toBeVisible()
  if (process.env.SHOTS) await customer.screenshot({ path: `${process.env.SHOTS}/cupom.png`, fullPage: true })

  await signIn(owner, place.user.username)
  await owner.goto(`/e/${place.id}/comandas`)
  await owner.getByRole('button', { name: 'Reabrir' }).click()
  await expect(owner.getByRole('listitem', { name: 'Comanda de Mesa 7 (Areia)' })).toContainText('Falta R$ 0,00')
  expect(errors).toEqual([])
})
