import { randomUUID } from 'node:crypto'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { addStaff, newPlace, root, signIn } from './helpers'

/** Só com SHOTS=pasta, para conferir o visual. */
async function shot(page: Page | Locator, name: string) {
  if (!process.env.SHOTS) return
  // Na imagem comprida o cabeçalho fixo cobriria o meio do relatório.
  if (!('goto' in page)) await page.evaluate((e) => { for (const h of e.ownerDocument.querySelectorAll('header, nav')) if (getComputedStyle(h).position !== 'static') (h as HTMLElement).style.visibility = 'hidden' })
  await new Promise((done) => setTimeout(done, 500))
  await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` })
}

test('o estoque baixa com a venda, avisa no Início, e a entrada refaz o custo', async ({ page }) => {
  test.setTimeout(60_000)
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  const place = await newPlace()
  const [c] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'Petiscos') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${place.id}, ${c.id}, 'Isca', 4000) returning id`
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/estoque`)
  await expect(page.getByText('Nenhum insumo ainda')).toBeVisible()

  await page.getByRole('button', { name: 'Novo insumo' }).click()
  await page.getByLabel('Insumo', { exact: true }).fill('Peixe')
  await page.getByLabel('Custo por kg').fill('40,00')
  await page.getByLabel('Tem agora (kg)').fill('2')
  await page.getByLabel('Avisar com (kg)').fill('1,5')
  await page.getByRole('button', { name: 'Cadastrar insumo' }).click()
  const card = page.getByTestId('stock-Peixe')
  await expect(card).toContainText('OK')
  await root`insert into public.product_costs (establishment_id, product_id, ingredient_id, quantity) select ${place.id}, ${product.id}, id, 0.3 from public.ingredients where establishment_id = ${place.id}`

  // Uma venda no PDV tira do estoque.
  await page.goto(`/e/${place.id}/pdv`)
  const opened = await page.request.post(`/e/${place.id}/pdv/acao`, { headers: { origin: 'http://localhost:3000' }, data: { kind: 'open', cents: 0 } })
  expect(await opened.json()).toEqual({ result: 'ok' })
  const sold = await page.request.post(`/e/${place.id}/pdv/acao`, { headers: { origin: 'http://localhost:3000' }, data: {
    kind: 'sale', key: randomUUID(), note: '', spotId: null, place: 'Balcão', method: 'pix', cents: 8000, handed: true, items: [{ productId: product.id, quantity: 2, optionIds: [] }] } })
  expect(await sold.json()).toMatchObject({ number: 1 })
  await page.goto(`/e/${place.id}`)
  await expect(page.getByText('1 insumo no estoque mínimo')).toBeVisible()
  await expect(page.getByText('Peixe (1,4 kg)')).toBeVisible()
  await shot(page, 'inicio')
  await page.getByText('1 insumo no estoque mínimo').click()
  await expect(card).toContainText('Baixo')
  await page.getByRole('button', { name: 'Vencidos' }).click()
  await expect(page.getByText('Nada vencido')).toBeVisible()
  await page.getByRole('button', { name: 'Estoque baixo' }).click()
  await expect(card).toBeVisible()
  await shot(page, 'estoque')

  await card.getByRole('button', { name: 'Entrada de Peixe' }).click()
  const sheet = page.getByRole('dialog')
  await sheet.getByLabel('Comprou (kg)').fill('5')
  await sheet.getByLabel('Pagou no total').fill('210,00')
  await expect(sheet.getByText('Novo custo: R$ 42,00/kg')).toBeVisible()
  await shot(page, 'entrada')
  await sheet.getByRole('button', { name: 'Registrar entrada' }).click()
  await expect(page.getByText('Nada acabando')).toBeVisible()
  await page.getByRole('button', { name: 'Ver todos' }).click()
  await expect(card).toContainText('6,4')
  await expect(card).toContainText('R$ 42,00/kg')
  await card.getByRole('button', { name: 'Contar Peixe' }).click()
  await expect(sheet.getByText('Pedido 1')).toBeVisible()
  await shot(page, 'contar')
  await sheet.getByLabel('Quanto tem agora (kg)').fill('6')
  await sheet.getByRole('button', { name: 'Salvar contagem' }).click()
  await expect(card.getByText('6', { exact: true })).toBeVisible()
  expect(errors).toEqual([])
})

test('relatórios no Início: vendas, lucratividade e garçons, por período', async ({ page }) => {
  test.setTimeout(60_000)
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  const place = await newPlace()
  const waiter = await addStaff(place.id, 'waiter')
  await root`update public.establishments set service_percent = 10 where id = ${place.id}`
  const [food] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'Petiscos') returning id`
  const [drink] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'Bebidas') returning id`
  const products = await root`insert into public.products (establishment_id, category_id, name, price_cents) values
    (${place.id}, ${food.id}, 'Isca de peixe', 4500), (${place.id}, ${food.id}, 'Picanha', 9000), (${place.id}, ${drink.id}, 'Água de coco', 800) returning id, name, price_cents`
  const cost: Record<string, number> = { 'Isca de peixe': 1350, Picanha: 4200 }
  for (const p of products.filter((x) => cost[x.name])) await root`insert into public.product_costs (establishment_id, product_id, name, amount_cents) values (${place.id}, ${p.id}, 'Insumos', ${cost[p.name]})`
  await root`insert into public.product_targets (product_id, establishment_id, cmv_percent) values (${products[1].id}, ${place.id}, 30)`
  // Uma semana de vendas pagas.
  for (let ago = 0; ago < 7; ago++) {
    const at = root`now() - make_interval(days => ${ago})`
    const [tab] = await root`insert into public.tabs (establishment_id, spot_name, status, service_percent) values (${place.id}, 'Mesa 1', 'closed', 10) returning id`
    const lines = products.map((p, i) => ({ id: p.id as string, name: p.name as string, price_cents: p.price_cents as number, quantity: 1 + (ago * (i + 2)) % 5 }))
    const total = lines.reduce((t, l) => t + l.price_cents * l.quantity, 0)
    const [o] = await root`insert into public.orders (establishment_id, idempotency_key, number, spot_name, status, total_cents, tab_id, approved_by, created_at)
      values (${place.id}, ${randomUUID()}, ${ago + 1}, 'Mesa 1', 'delivered', ${total}, ${tab.id}, ${waiter.id}, ${at}) returning id`
    for (const l of lines) await root`insert into public.order_items (establishment_id, order_id, product_id, product_name, station, unit_price_cents, quantity) values (${place.id}, ${o.id}, ${l.id}, ${l.name}, 'kitchen', ${l.price_cents}, ${l.quantity})`
    await root`insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by, created_at) values (${place.id}, ${tab.id}, ${['pix', 'cash', 'card'][ago % 3]}, ${Math.round(total * 1.1)}, ${randomUUID()}, ${place.user.id}, ${at})`
  }
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}`)
  const reports = page.getByRole('region', { name: 'Relatórios' })
  await expect(reports.getByRole('heading', { name: 'Receita, custo e lucro' })).toBeVisible()
  await expect(reports.getByText('Pedidos', { exact: true }).first().locator('..')).toContainText('7')
  const bars = reports.getByRole('group', { name: 'Receita por dia' }).getByRole('button')
  await expect(bars).toHaveCount(7)
  await bars.first().click()
  await expect(bars.first()).toHaveAttribute('aria-pressed', 'true')
  await shot(reports, 'vendas')

  await reports.getByRole('link', { name: 'Lucratividade' }).click()
  await expect(reports.getByText('1 produto vendido não tem custo lançado')).toBeVisible()
  await expect(reports.getByTestId('profit-Picanha')).toContainText('CMV 46,7%, meta 30%')
  await expect(reports.getByTestId('profit-Água de coco')).toContainText('Sem custo')
  await shot(reports, 'lucro')

  await reports.getByRole('link', { name: 'Garçons' }).click()
  await expect(reports.getByTestId(`waiter-${waiter.username}`)).toContainText('7 atendimentos')
  await shot(reports, 'garcons')
  await reports.getByRole('link', { name: 'Hoje' }).click()
  await expect(reports.getByTestId(`waiter-${waiter.username}`)).toContainText('1 atendimento,')
  await reports.getByRole('link', { name: 'Escolher datas' }).click()
  await reports.getByLabel('De', { exact: true }).fill('2025-01-01')
  await reports.getByLabel('Até').fill('2025-01-02')
  await reports.getByRole('button', { name: 'Ver período' }).click()
  await expect(reports.getByText('Nenhuma venda neste período.')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

  // O dono liga a comissão; o garçom vê a própria no Início.
  await page.goto(`/e/${place.id}/configuracoes?aba=operacao`)
  await page.getByText('Comissão do garçom').click()
  await page.getByLabel('Porcentagem da comissão').fill('5')
  await page.getByRole('button', { name: 'Salvar' }).click()
  await expect(page.getByRole('status')).toHaveText('Salvo.')
  await page.goto(`/e/${place.id}?relatorio=garcons`)
  await expect(reports.getByTestId(`waiter-${waiter.username}`)).toContainText('Comissão R$')
  await shot(reports, 'garcons-comissao')

  // O garçom não vê relatório nem estoque.
  await page.context().clearCookies()
  await signIn(page, waiter.username)
  await page.goto(`/e/${place.id}`)
  await expect(page.getByRole('heading', { name: 'Atalhos' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Relatórios' })).toHaveCount(0)
  const mine = page.getByRole('region', { name: 'Minha comissão' })
  await mine.getByRole('link', { name: '7 dias' }).click()
  await expect(mine).toContainText('7 atendimentos')
  await expect(mine).toContainText('5% sobre')
  await shot(page.locator('main'), 'minha-comissao')
  expect((await page.goto(`/e/${place.id}/estoque`))!.status()).toBe(404)
  expect(errors.filter((e) => !e.includes('404'))).toEqual([])
})
