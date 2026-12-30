import { expect, test } from '@playwright/test'
import { fakeMercadoPago } from '../fake-mercado-pago'
import { connectMercadoPago, customerTab, newPlace, openTable, root, sendOrder, signIn } from './helpers'

const FAKE_SDK = `window.MercadoPago = class {
  bricks() { return { create: async (name, id, settings) => {
    const button = document.createElement('button')
    button.type = 'button'; button.textContent = 'Pagar no formulário de teste'
    button.onclick = () => settings.callbacks.onSubmit({ token: 'tok_teste_123', payment_method_id: 'master', payer: { identification: { type: 'CPF', number: '123.456.789-09' } } }, { paymentTypeId: settings.customization.paymentMethods.types?.excluded.includes('credit_card') ? 'debit_card' : 'credit_card' }).catch(() => {})
    document.getElementById(id).append(button)
    settings.callbacks.onReady()
    return { unmount: () => button.remove() }
  } } }
}`

test('o dono conecta o Mercado Pago e o cliente paga metade no Pix e metade no cartão', async ({ browser, page: owner }) => {
  test.setTimeout(120_000)
  const mp = await fakeMercadoPago()
  try {
    const place = await newPlace()
    const [category] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'x') returning id`
    await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${place.id}, ${category.id}, 'Isca', 4000)`
    const [sector] = await root`insert into public.sectors (establishment_id, name) values (${place.id}, 'Areia') returning id`
    const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${place.id}, ${sector.id}, 'table', '7') returning qr_token`

    await signIn(owner, place.user.username)
    // Confere para onde o app mandaria o dono, sem sair para o Mercado Pago de verdade. O redirecionamento
    // é parado na origem porque o Playwright não intercepta o destino dele.
    let sent = new URL('http://vazio')
    await owner.route('**/mercado-pago/conectar?*', async (route) => {
      const response = await route.fetch({ maxRedirects: 0 })
      sent = new URL(response.headers().location)
      await route.fulfill({ status: 200, contentType: 'text/html', body: 'Mercado Pago', headers: { 'Set-Cookie': response.headers()['set-cookie'] } })
    })
    await owner.goto(`/e/${place.id}/configuracoes?aba=pagamentos`)
    await owner.getByRole('link', { name: 'Conectar Mercado Pago' }).click()
    await expect(owner.getByText('Mercado Pago', { exact: true })).toBeVisible()
    expect(sent.origin).toBe('https://auth.mercadopago.com')
    expect(sent.searchParams.get('code_challenge_method')).toBe('S256')
    expect(sent.searchParams.get('redirect_uri')).toBe('http://localhost:3000/mercado-pago/retorno')
    // Resposta forjada, com outro state, não conecta nada.
    await owner.goto('/mercado-pago/retorno?code=falso&state=errado')
    expect(mp.grants.length).toBe(0)
    await owner.goto(`/e/${place.id}/configuracoes?aba=pagamentos`)
    await owner.getByRole('link', { name: 'Conectar Mercado Pago' }).click()
    await expect(owner.getByText('Mercado Pago', { exact: true })).toBeVisible()
    await owner.goto(`/mercado-pago/retorno?code=abc&state=${sent.searchParams.get('state')}`)
    await expect(owner.getByText('Mercado Pago conectado. Os clientes já podem')).toBeVisible()
    expect(mp.grants[0]).toMatchObject({ grant_type: 'authorization_code', code: 'abc' })

    const customer = await (await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] })).newPage()
    const errors: string[] = []
    customer.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    await openTable(customer, `/q/${spot.qr_token}`)
    await customer.getByRole('button', { name: 'Adicionar Isca' }).click()
    await sendOrder(customer)
    await customerTab(customer, 'Conta')
    const bill = customer.getByRole('region', { name: 'Sua conta' })
    await bill.getByRole('button', { name: 'Dividir a conta' }).click({ timeout: 20_000 })
    await expect(bill.getByLabel('Valor a pagar')).toHaveValue(/20,00/)
    if (process.env.SHOTS) await customer.screenshot({ path: `${process.env.SHOTS}/conta-dividir.png`, fullPage: true })
    const keys: string[] = []
    customer.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/mesa/pagar')) keys.push(r.postDataJSON().key) })
    mp.state.refuseOrders = true
    await bill.getByRole('button', { name: 'Pix', exact: true }).click()
    await expect(bill.getByText('O Mercado Pago recusou o Pix. Pague de outro jeito ou chame o garçom.')).toBeVisible()
    mp.state.refuseOrders = false
    await bill.getByRole('button', { name: 'Pix', exact: true }).click()
    await expect(bill.getByAltText('QR Code do Pix')).toBeVisible()
    const timer = bill.getByRole('timer')
    await expect(timer).toHaveText(/Pix expira em\s*\d{2}:\d{2}/)
    const before = await timer.innerText()
    await expect(timer).not.toHaveText(before)
    // Cada tentativa leva uma chave, e depois da recusa ela é outra (RF-08).
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(2)
    await bill.getByRole('button', { name: 'Copiar código Pix' }).click()
    await expect(bill.getByRole('button', { name: 'Código copiado' })).toBeVisible()
    expect(await customer.evaluate(() => navigator.clipboard.readText())).toBe(await bill.getByTestId('pix-code').textContent())
    if (process.env.SHOT) await customer.screenshot({ path: process.env.SHOT, fullPage: true })
    mp.pay(mp.orders[0])
    await expect(bill).toContainText('Já pago', { timeout: 40_000 })
    // O formulário de verdade é do Mercado Pago; aqui um de mentira entrega o mesmo que ele entregaria.
    await customer.route('https://sdk.mercadopago.com/js/v2', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_SDK }))
    await expect(bill.getByLabel('Valor a pagar')).toHaveValue(/20,00/)
    await bill.getByRole('button', { name: 'Cartão', exact: true }).click()
    await bill.getByRole('button', { name: 'Voltar' }).click()
    await bill.getByRole('button', { name: 'Cartão', exact: true }).click()
    if (process.env.SHOTS) await customer.screenshot({ path: `${process.env.SHOTS}/cartao-digitar.png`, fullPage: true })
    await bill.getByRole('button', { name: 'Pagar no formulário de teste' }).click()
    await expect(customer.getByRole('heading', { name: 'Conta paga' })).toBeVisible({ timeout: 40_000 })
    await owner.goto(`/e/${place.id}/comandas`)
    await owner.getByText('Ver itens e recebimentos').click()
    await expect(owner.getByText('Pix R$ 20,00 de Ana Souza, pelo celular do cliente')).toBeVisible()
    await expect(owner.getByText('Cartão R$ 20,00 de Ana Souza, pelo celular do cliente')).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    await mp.close()
  }
})

test('checkout do PDV retoma o Pix e recebe cartão pelo formulário do Mercado Pago', async ({ page }) => {
  test.setTimeout(120_000)
  const mp = await fakeMercadoPago()
  try {
    const place = await newPlace()
    const [category] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'Bebidas') returning id`
    await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${place.id}, ${category.id}, 'Coco', 1000)`
    await connectMercadoPago(page, place)
    await page.goto(`/e/${place.id}/pdv`)
    await page.getByLabel('Troco inicial').fill('100')
    await page.getByRole('button', { name: 'Abrir Caixa' }).click()
    const sell = async (method = 'Pix') => {
      await page.getByRole('button', { name: 'Vender Coco' }).click()
      const group = page.getByRole('group', { name: 'Forma de pagamento' })
      await expect(group.getByRole('button')).toHaveText(['Dinheiro', 'Pix', 'Crédito', 'Débito'])
      await group.getByRole('button', { name: method, exact: true }).click()
    }
    await sell()
    await expect(page.getByRole('timer')).toBeVisible()
    const code = await page.getByTestId('pix-code').textContent()
    await expect(page.getByText('Imprimir recibo')).toHaveCount(0)
    await page.getByRole('link', { name: 'Voltar ao PDV' }).click()
    await sell()
    await page.getByRole('link', { name: 'Retomar pedido #1' }).click()
    await expect(page.getByTestId('pix-code')).toHaveText(code!)
    expect(mp.orders).toHaveLength(1)
    mp.pay(mp.orders[0])
    await expect(page.getByText(/Pagamento confirmado · Pix/)).toBeVisible({ timeout: 40_000 })
    await page.getByRole('link', { name: 'Voltar ao PDV' }).click()
    await page.route('https://sdk.mercadopago.com/js/v2', (route) => route.fulfill({ contentType: 'text/javascript', body: FAKE_SDK }))
    for (const [label, type] of [['Crédito', 'credit_card'], ['Débito', 'debit_card']] as const) {
      await sell(label)
      await expect(page.getByText(/sem precisar de conta no Mercado Pago/)).toBeVisible()
      await expect(page.getByText(new RegExp('no cartão de ' + label, 'i'))).toBeVisible()
      await expect(page.getByText('Imprimir recibo')).toHaveCount(0)
      await page.getByRole('button', { name: 'Pagar no formulário de teste' }).click()
      await expect(page.getByText(/Pagamento confirmado · Cartão/)).toBeVisible()
      await expect(page.getByText('Imprimir recibo')).toBeVisible()
      expect(mp.orders.at(-1)?.method).toMatchObject({ type })
      await page.getByRole('link', { name: 'Voltar ao PDV' }).click()
    }
    expect(mp.orders).toHaveLength(3)
  } finally {
    await mp.close()
  }
})
