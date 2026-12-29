import { expect, test, type Page } from '@playwright/test'
import { addStaff, newPlace, openTable, root, signIn } from './helpers'

const shot = (page: Page, name: string) => process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : undefined
const watch = (page: Page) => {
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', (e) => errors.push(e.message))
  return errors
}
/** Uma foto de verdade, maior que o limite, para passar pela redução no aparelho. */
const photo = async (page: Page) => Buffer.from(await page.evaluate(() => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 1600, height: 1200 })
  const c = canvas.getContext('2d')!
  const sky = c.createLinearGradient(0, 0, 0, 1200)
  sky.addColorStop(0, '#f2b84b'); sky.addColorStop(1, '#b5541c')
  c.fillStyle = sky; c.fillRect(0, 0, 1600, 1200)
  c.fillStyle = '#fff6e5'; c.beginPath(); c.arc(800, 600, 380, 0, 7); c.fill()
  return canvas.toDataURL('image/png').split(',')[1]
}), 'base64')

test('produto com foto e custos: o preço sugerido entra, o lápis edita e a lixeira confirma', async ({ page, browser }) => {
  test.setTimeout(90_000)
  const errors = watch(page)
  const place = await newPlace()
  await root`insert into public.categories (establishment_id, name) values (${place.id}, 'Petiscos')`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${place.id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${place.id}, ${sector.id}, 'table', '1') returning qr_token`
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/cardapio`)

  await page.getByRole('link', { name: 'Insumos' }).click()
  await page.getByRole('button', { name: 'Novo insumo' }).click()
  await page.getByLabel('Insumo', { exact: true }).fill('Peixe')
  await page.getByLabel('Custo por kg').fill('40,00')
  await page.getByRole('button', { name: 'Cadastrar insumo' }).click()
  await expect(page.getByTestId('stock-Peixe')).toContainText('R$ 40,00/kg')
  await page.goto(`/e/${place.id}/cardapio`)

  await page.getByRole('button', { name: 'Novo item' }).click()
  const sheet = page.getByRole('dialog')
  await sheet.getByLabel('Arquivo da foto').setInputFiles({ name: 'isca.png', mimeType: 'image/png', buffer: await photo(page) })
  await expect(sheet.getByAltText('Foto do produto')).toBeVisible()
  await sheet.getByLabel('Produto', { exact: true }).fill('Isca de peixe')
  await sheet.getByLabel('Descrição').fill('Tiras crocantes com molho da casa.')
  await sheet.getByLabel('Preço de Venda').fill('30')
  await expect(sheet.getByText('Nenhum insumo ou custo lançado.')).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Aplicar Preço Sugerido' })).toBeDisabled()
  await sheet.getByLabel('Insumo cadastrado').selectOption({ label: 'Peixe (R$ 40,00/kg)' })
  await sheet.getByLabel('Qtd. em kg').fill('0,300')
  // Enter lança a linha e não salva o produto.
  await sheet.getByLabel('Qtd. em kg').press('Enter')
  await sheet.getByLabel('Custo avulso').fill('Embalagem')
  await sheet.getByLabel('Valor', { exact: true }).fill('1,50')
  await sheet.getByRole('button', { name: '+ Avulso' }).click()
  await expect(sheet.getByText('acima da meta', { exact: false }).first()).toContainText('45%')
  await expect(sheet.getByText('Sugerido: R$ 45,00')).toBeVisible()
  await sheet.getByRole('button', { name: 'Aplicar Preço Sugerido' }).click()
  await expect(sheet.getByLabel('Preço de Venda')).toHaveValue('45,00')
  await expect(sheet.getByText('30%, dentro da meta')).toBeVisible()
  await shot(page, 'produto-custos')
  await sheet.getByRole('button', { name: 'Criar produto' }).click()

  const card = page.getByTestId('product-Isca de peixe')
  await expect(card.getByText('R$ 45,00')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(card.getByText('CMV 30%')).toBeVisible()
  const picture = card.getByAltText('Foto de Isca de peixe')
  await expect.poll(() => picture.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(800)
  await shot(page, 'cardapio')

  // O cliente vê a foto e nenhum custo.
  const customer = await (await browser.newContext()).newPage()
  await openTable(customer, `/q/${spot.qr_token}`)
  await expect(customer.getByAltText('Foto de Isca de peixe')).toBeVisible()
  expect(await customer.content()).not.toMatch(/CMV|Embalagem|insumo/i)
  await shot(customer, 'cliente')

  await card.getByRole('button', { name: 'Editar Isca de peixe' }).click()
  await expect(sheet.getByText('0,3 kg a R$ 40,00')).toBeVisible()
  await sheet.getByLabel('Produto', { exact: true }).fill('Isca grande')
  // Fechar sem salvar avisa.
  page.once('dialog', (d) => void d.dismiss())
  await sheet.getByRole('button', { name: 'Fechar' }).click()
  await sheet.getByRole('button', { name: 'Salvar produto' }).click()
  const edited = page.getByTestId('product-Isca grande')
  await expect(edited.getByAltText('Foto de Isca grande')).toBeVisible()

  page.once('dialog', (d) => { expect(d.message()).toContain('Excluir Isca grande?'); void d.dismiss() })
  await edited.getByRole('button', { name: 'Excluir Isca grande' }).click()
  await expect(edited).toBeVisible()
  page.once('dialog', (d) => void d.accept())
  await edited.getByRole('button', { name: 'Excluir Isca grande' }).click()
  await expect(edited).toHaveCount(0)
  expect(errors).toEqual([])
})

test('o caixa abre, vende, dá troco, imprime, lança na mesa e fecha', async ({ page, context }) => {
  test.setTimeout(90_000)
  const errors = watch(page)
  const place = await newPlace()
  const cashier = await addStaff(place.id, 'cashier')
  await root`update public.establishments set service_percent = 10 where id = ${place.id}`
  const [category] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'Tudo') returning id`
  await root`insert into public.products (establishment_id, category_id, name, price_cents, asks_doneness) values (${place.id}, ${category.id}, 'Água de coco', 1000, false), (${place.id}, ${category.id}, 'Picanha', 9000, true)`
  const [meat] = await root`select id from public.products where establishment_id = ${place.id} and name = 'Picanha'`
  await root`insert into public.product_options (establishment_id, product_id, name, price_cents) values (${place.id}, ${meat.id}, 'Queijo', 500)`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${place.id}, 'Areia') returning id`
  await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${place.id}, ${sector.id}, 'table', '1')`
  await page.addInitScript(() => { window.print = () => { document.body.dataset.printed = document.querySelector('.paper')?.textContent ?? '' } })
  await signIn(page, cashier.username)
  await page.goto(`/e/${place.id}`)
  await page.getByRole('navigation', { name: 'Atalhos' }).getByRole('link', { name: 'PDV' }).click()

  await expect(page.getByText('Caixa Fechado', { exact: true })).toBeVisible()
  await page.getByLabel('Troco inicial').fill('100')
  await page.getByRole('button', { name: 'Abrir Caixa' }).click()
  const cash = page.getByRole('region', { name: 'Caixa' })
  await expect(cash.getByText('Caixa aberto')).toBeVisible()

  const sale = page.getByRole('region', { name: 'Venda' })
  const coco = page.getByRole('button', { name: 'Vender Água de coco' })
  await coco.click()
  await coco.click()
  await expect(sale.getByRole('button', { name: 'Escolha a forma de pagamento' })).toBeDisabled()
  await sale.getByRole('button', { name: 'Dinheiro' }).click()
  await sale.getByRole('button', { name: 'R$ 50,00' }).click()
  await expect(sale.getByText('Troco: R$ 30,00')).toBeVisible()
  await shot(page, 'pdv-venda')

  // Sem resposta, a venda trava e a repetição não duplica.
  await page.route('**/pdv/acao', async (route) => { await route.fetch(); await route.abort() }, { times: 1 })
  await sale.getByRole('button', { name: 'Finalizar R$ 20,00' }).click()
  await expect(sale.getByText(/Sem resposta/)).toBeVisible()
  await expect(coco).toBeDisabled()
  await sale.getByRole('button', { name: 'Tentar de novo' }).click()
  await expect(sale.getByText('Venda 1 registrada: R$ 20,00 em dinheiro.')).toBeVisible()
  await expect(sale.getByText('Troco: R$ 30,00')).toBeVisible()
  await expect(cash).toContainText('R$ 120,00')
  await sale.getByRole('button', { name: 'Recibo' }).click()
  await expect.poll(() => page.evaluate(() => document.body.dataset.printed)).toMatch(/Documento não fiscal/)
  await sale.getByRole('button', { name: 'Comanda' }).click()
  await expect.poll(() => page.evaluate(() => document.body.dataset.printed)).toMatch(/^Pedido 1Balcão.*2x Água de coco$/)

  // Na mesa: ponto, adicional, taxa, e a conta fica para depois.
  await page.getByRole('button', { name: 'Vender Picanha' }).click()
  await sale.getByRole('button', { name: 'Mal passada' }).click()
  await sale.getByRole('button', { name: /^Queijo/ }).click()
  await sale.getByLabel('Para quem').selectOption({ label: 'Mesa 1, livre' })
  await expect(sale.getByText('Taxa de serviço (10%)')).toBeVisible()
  await sale.getByRole('button', { name: 'Lançar na comanda' }).click()
  await expect(sale.getByText('Pedido 2 lançado na comanda de Mesa 1 (Areia).')).toBeVisible()
  await page.getByRole('button', { name: 'Mesas a receber (1), R$ 104,50' }).click()
  await page.getByRole('dialog').getByText('Mesa 1 (Areia)').click()
  page.once('dialog', (d) => void d.accept())
  await page.getByRole('button', { name: 'Receber em pix de Mesa 1 (Areia)' }).click()
  await expect(page.getByText('Nenhuma mesa com conta aberta.')).toBeVisible()
  await page.getByRole('button', { name: 'Fechar', exact: true }).click()

  await cash.getByRole('button', { name: 'Sangria' }).click()
  await page.getByLabel('Valor', { exact: true }).fill('20')
  await page.getByRole('button', { name: 'Registrar sangria' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(cash).toContainText('R$ 100,00')
  await cash.getByRole('button', { name: 'Fechar Caixa' }).click()
  const closing = page.getByRole('dialog')
  await closing.getByLabel('Valor Contado').fill('95')
  await expect(closing.getByText('Diferença: faltam R$ 5,00')).toBeVisible()
  await shot(page, 'pdv-fechar')
  await closing.getByRole('button', { name: 'Fechar Caixa' }).click()
  await expect(page.getByText('Caixa Fechado', { exact: true })).toBeVisible()

  // O caixa não abre o cardápio nem os custos.
  await context.request.get(`/e/${place.id}/cardapio`).then((r) => expect(r.status()).toBe(404))
  await page.setViewportSize({ width: 360, height: 740 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  // O próprio teste derruba uma resposta; fora isso, nenhum erro.
  expect(errors.filter((e) => !e.includes('ERR_FAILED'))).toEqual([])
  const [{ n }] = await root`select count(*)::int as n from public.orders where establishment_id = ${place.id}`
  expect(n).toBe(2)
})

test('item do bar pergunta se precisa de preparo, e não salva sem resposta', async ({ page }) => {
  const place = await newPlace()
  await root`insert into public.categories (establishment_id, name, station) values (${place.id}, 'Bebidas', 'bar')`
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/cardapio`)
  await page.getByRole('button', { name: 'Novo item' }).click()
  const sheet = page.getByRole('dialog')
  await sheet.getByLabel('Produto', { exact: true }).fill('Refrigerante lata')
  await sheet.getByLabel('Preço de Venda').fill('6,00')
  await sheet.getByRole('button', { name: 'Criar produto' }).click()
  const [{ n }] = await root`select count(*)::int as n from public.products where establishment_id = ${place.id}`
  expect(n).toBe(0)
  await sheet.getByText('Já vem pronta').click()
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/preparo.png` })
  await sheet.getByRole('button', { name: 'Criar produto' }).click()
  await expect.poll(async () => (await root`select needs_prep from public.products where establishment_id = ${place.id}`)[0]?.needs_prep).toBe(false)
})

test('o dono libera o caixa para solicitar e a gestão decide em Pedidos', async ({ page, browser }) => {
  test.setTimeout(90_000)
  const place = await newPlace()
  const cashier = await addStaff(place.id, 'cashier')
  const [category] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'Tudo') returning id`
  await root`insert into public.products (establishment_id, category_id, name, price_cents, asks_doneness)
    values (${place.id}, ${category.id}, 'Água de coco', 1000, false)`
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/usuarios`)
  const member = page.getByTestId(`member-${cashier.username}`)
  await member.getByText('Gerenciar').click()
  await member.getByRole('button', { name: 'Permitir solicitação' }).click()
  await expect(page.getByRole('status')).toHaveText('Salvo.')
  const context = await browser.newContext()
  try {
    const seller = await context.newPage()
    await signIn(seller, cashier.username)
    await seller.goto(`/e/${place.id}/pdv`)
    await seller.getByLabel('Troco inicial').fill('100')
    await seller.getByRole('button', { name: 'Abrir Caixa' }).click()
    await expect(seller.getByText('Caixa aberto', { exact: true })).toBeVisible()
    await seller.getByRole('button', { name: 'Vender Água de coco' }).click()
    const sale = seller.getByRole('region', { name: 'Venda' })
    await sale.getByRole('button', { name: 'Dinheiro' }).click()
    await sale.getByRole('button', { name: 'R$ 50,00' }).click()
    await sale.getByRole('button', { name: 'Finalizar R$ 10,00' }).click()
    await sale.getByRole('button', { name: 'Solicitar cancelamento' }).click()
    await seller.getByLabel('Justificativa').fill('Lançamento duplicado no caixa')
    await seller.getByRole('dialog').getByText('Confirmar', { exact: true }).click()
    await expect(sale.getByText('Cancelamento solicitado à gestão.')).toBeVisible()
    await page.goto(`/e/${place.id}/pedidos`)
    const queue = page.getByRole('region', { name: 'Cancelamentos solicitados pela equipe' })
    await expect(queue).toContainText('Lançamento duplicado no caixa')
    await queue.getByRole('button', { name: 'Manter venda' }).click()
    await page.getByLabel('Justificativa').fill('Venda conferida com o cliente')
    await page.getByRole('dialog').getByText('Confirmar', { exact: true }).click()
    await expect(queue).toHaveCount(0)
  } finally {
    await context.close()
  }
})
