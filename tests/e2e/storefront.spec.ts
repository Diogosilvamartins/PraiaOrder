import { expect, test } from '@playwright/test'
import { addStaff, newPlace, openTable, root, signIn } from './helpers'

async function setup() {
  const place = await newPlace()
  const [category] = await root`insert into public.categories (establishment_id, name, emoji) values (${place.id}, 'Petiscos', '🍤') returning id`
  await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${place.id}, ${category.id}, 'Isca', 4000)`
  await root`insert into public.establishment_profiles (establishment_id, description, whatsapp, address) values (${place.id}, 'Peixe na brasa, pé na areia', '557332310000', 'Praia da Concha, Itacaré')`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${place.id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${place.id}, ${sector.id}, 'table', '3') returning qr_token`
  const [{ slug }] = await root`select slug from public.establishments where id = ${place.id}`
  return { ...place, slug: slug as string, qr: spot.qr_token as string }
}

test('o dono cria um evento, e ele aparece na página pública e no cardápio da mesa', async ({ page, browser }) => {
  const place = await setup()
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/cardapio`)
  await page.getByRole('link', { name: 'Eventos' }).click()
  await page.getByRole('button', { name: 'Novo evento' }).click()
  await page.getByLabel('Título').fill('Samba ao vivo')
  await page.getByLabel(/^Dia e hora/).fill('2099-01-10T16:00')
  await page.getByRole('button', { name: 'Criar evento' }).click()
  await expect(page.getByTestId('event-Samba ao vivo')).toContainText('sáb., 10/01, 16:00')

  const customer = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage()
  const errors: string[] = []
  customer.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await customer.goto(`/loja/${place.slug}`)
  await expect(customer.getByRole('heading', { level: 1, name: place.name })).toBeVisible()
  await expect(customer).toHaveTitle(place.name)
  await expect(customer.getByRole('region', { name: 'Eventos e promoções' })).toContainText('Samba ao vivo')
  await expect(customer.getByText('Praia da Concha, Itacaré')).toBeVisible()
  expect(await customer.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  if (process.env.SHOTS) await customer.screenshot({ path: `${process.env.SHOTS}/loja-celular.png`, fullPage: true })
  await customer.getByRole('link', { name: 'Ver cardápio', exact: true }).click()
  await expect(customer.getByText('Isca')).toBeVisible()
  await expect(customer.getByText('Samba ao vivo')).toBeVisible()
  await openTable(customer, `/q/${place.qr}`)
  await expect(customer.getByText('Samba ao vivo')).toBeVisible()
  expect(errors).toEqual([])

  await page.getByRole('switch', { name: 'Samba ao vivo aparecendo' }).click()
  await expect(page.getByTestId('event-Samba ao vivo')).toContainText('Escondido')
  // O interruptor muda na hora do toque; só volta a aceitar toque depois de gravado.
  await expect(page.getByRole('switch', { name: 'Samba ao vivo aparecendo' })).toBeEnabled()
  await customer.goto(`/loja/${place.slug}`)
  await expect(customer.getByText('Samba ao vivo')).toHaveCount(0)
  expect((await customer.goto('/loja/nao-existe'))!.status()).toBe(404)
})

test('com a opção ligada, o chamado aparece só para o garçom da mesa', async ({ page, browser }) => {
  const place = await setup()
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/configuracoes?aba=operacao`)
  await page.getByText('Chamado só para o garçom da mesa').click()
  await page.getByRole('button', { name: 'Salvar' }).click()
  await expect(page.getByText('Salvo.')).toBeVisible()
  const [ana, bia] = [await addStaff(place.id, 'waiter'), await addStaff(place.id, 'waiter')]
  const open = async (username: string) => {
    const screen = await (await browser.newContext()).newPage()
    await signIn(screen, username)
    return screen
  }
  const [first, second] = [await open(ana.username), await open(bia.username)]
  await first.goto(`/e/${place.id}/mesas`)
  await first.getByTestId('floor-3').getByRole('button', { name: 'Mesa 3' }).first().click()
  await first.getByRole('button', { name: 'Assumir esta mesa' }).click()
  await expect(first.getByText('Você cuida desta mesa')).toBeVisible()

  const customer = await (await browser.newContext()).newPage()
  await openTable(customer, `/q/${place.qr}`)
  await customer.getByRole('button', { name: 'Chamar garçom' }).click()
  await expect(customer.getByText('Garçom a caminho')).toBeVisible()
  await first.goto(`/e/${place.id}/pedidos`)
  await expect(first.getByText('Mesa 3 (Areia) está chamando')).toBeVisible()
  await second.goto(`/e/${place.id}/pedidos`)
  await expect(second.getByRole('heading', { level: 1, name: 'Pedidos' })).toBeVisible()
  await expect(second.getByText('está chamando')).toHaveCount(0)

  // O dono troca com um toque.
  await page.goto(`/e/${place.id}/mesas`)
  await page.getByTestId('floor-3').getByRole('button', { name: 'Mesa 3' }).first().click()
  await page.getByRole('group', { name: 'Garçom da mesa' }).getByRole('button', { name: bia.username }).click()
  await expect(page.getByRole('group', { name: 'Garçom da mesa' }).getByRole('button', { name: bia.username })).toHaveAttribute('aria-pressed', 'true')
  await second.reload()
  await expect(second.getByText('Mesa 3 (Areia) está chamando')).toBeVisible()

  customer.on('dialog', (dialog) => void dialog.accept())
  await customer.getByRole('button', { name: 'Sair da mesa' }).click()
  await expect(customer.getByRole('heading', { name: 'Você saiu da mesa' })).toBeVisible()
  await customer.goto('/mesa')
  await expect(customer.getByRole('heading', { name: 'Leia o QR de novo' })).toBeVisible()
})
