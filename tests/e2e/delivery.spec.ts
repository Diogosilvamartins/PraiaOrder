import { randomUUID } from 'node:crypto'
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { addStaff, newPlace, protectPayments, root, signIn } from './helpers'

const STORE = { latitude: -14.277, longitude: -38.996 }
const HOME = { latitude: -14.281, longitude: -38.992 }
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64')

/** Aparelho com localização. As imagens do mapa são de mentira: o teste não sai para a internet. */
async function device(browser: Browser, geolocation?: { latitude: number; longitude: number }): Promise<BrowserContext> {
  const context = await browser.newContext(geolocation ? { geolocation, permissions: ['geolocation'] } : {})
  await context.route('https://tile.openstreetmap.org/**', (route) => route.fulfill({ contentType: 'image/png', body: PIXEL }))
  return context
}
/** Só com SHOTS=pasta, para conferir o visual. */
async function shot(page: Page | Locator, name: string) {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` })
}

test('do link à porta: o dono liga, o cliente pede de onde está e acompanha o entregador no mapa', async ({ browser }) => {
  test.setTimeout(150_000)
  const place = await newPlace()
  const [food] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'Petiscos') returning id`
  const [drink] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'Bebidas') returning id`
  await root`insert into public.products (establishment_id, category_id, name, description, price_cents, station, asks_doneness) values
    (${place.id}, ${food.id}, 'Picanha', 'Na brasa, com farofa', 6000, 'kitchen', true), (${place.id}, ${drink.id}, 'Água de coco', '', 800, 'bar', false)`
  const courierUser = await addStaff(place.id, 'courier')
  const errors: string[] = []
  const open = async (context: BrowserContext) => {
    const page = await context.newPage()
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    return page
  }

  // O dono liga o delivery de dentro do estabelecimento.
  const owner = await open(await device(browser, STORE))
  await signIn(owner, place.user.username)
  await owner.goto(`/e/${place.id}/configuracoes?aba=delivery`)
  await expect(owner.getByRole('heading', { name: 'Link do seu delivery' })).toHaveCount(0)
  await owner.getByText('Fazer entregas').click()
  await owner.getByLabel('Taxa de entrega').fill('7,00')
  await owner.getByRole('button', { name: 'Estou nele agora' }).click()
  await expect(owner.getByRole('region', { name: 'Onde fica o estabelecimento' })).toBeVisible()
  await owner.getByText('Limitar a distância').click()
  await owner.getByLabel('Entregar até quantos quilômetros').fill('2')
  await shot(owner, 'config')
  await owner.getByRole('button', { name: 'Salvar' }).click()
  await expect(owner.getByText('Salvo.')).toBeVisible()
  const link = await owner.getByRole('link', { name: /\/delivery\// }).getAttribute('href')

  // O cliente, sem login nenhum.
  const customerDevice = await device(browser, HOME)
  const customer = await open(customerDevice)
  await customer.goto(link!)
  await customer.getByPlaceholder('Buscar no cardápio...').fill('agua')
  await expect(customer.getByRole('button', { name: 'Adicionar Picanha' })).toHaveCount(0)
  await customer.getByRole('button', { name: 'Adicionar Água de coco' }).click()
  await customer.getByRole('button', { name: 'Todos' }).click()
  await customer.getByRole('button', { name: 'Adicionar Picanha' }).click()
  await expect(customer.getByRole('button', { name: 'Mais um Picanha' })).toBeVisible()
  await shot(customer, 'menu')
  await customer.getByRole('button', { name: /2 itens/ }).last().click()
  const cart = customer.getByRole('dialog', { name: 'Seu pedido' })
  await cart.getByRole('button', { name: 'Mal passada' }).click()
  // A observação vem logo antes de como pagar.
  const top = async (target: Locator) => (await target.boundingBox())!.y
  const note = cart.getByRole('textbox', { name: 'Observação' })
  expect(await top(cart.getByLabel('WhatsApp'))).toBeLessThan(await top(note))
  expect(await top(note)).toBeLessThan(await top(cart.getByText('Como pagar', { exact: true })))
  await note.fill('Sem gelo')
  await cart.getByRole('button', { name: 'Onde estou' }).click()
  await expect(cart.getByRole('region', { name: 'Onde entregar' })).toBeVisible()
  await expect(cart.getByText(/Fica a \d+ m do estabelecimento/)).toBeVisible()
  await cart.getByLabel('Ponto de referência').fill('Em frente ao posto 5')
  await cart.getByLabel('Nome').fill('Ana Souza')
  await cart.getByLabel('WhatsApp').fill('(73) 99999-0000')
  await expect(cart.getByRole('button', { name: 'Agora' })).toHaveCount(0)
  await cart.getByLabel('Troco para quanto?').fill('100')
  await expect(cart.getByText('R$ 75,00')).toBeVisible()
  await shot(customer, 'carrinho')
  // O pedido chega, a resposta se perde e a segunda tentativa não duplica.
  let lost = true
  await customer.route('**/pedido', async (route) => {
    if (!lost) return route.continue()
    lost = false
    await route.fetch()
    await route.abort('internetdisconnected')
  })
  await cart.getByRole('button', { name: 'Enviar pedido' }).click()
  await expect(cart.getByRole('status', { name: 'Situação do envio' })).toContainText('Sem resposta')
  await cart.getByRole('button', { name: 'Tentar de novo' }).click()
  await expect(customer).toHaveURL(/\/delivery\/[0-9a-f]{32}\/[0-9a-f-]{36}$/)
  await expect(customer.getByText('Pedido 1', { exact: true })).toBeVisible()
  await expect(customer.getByText('1 de 5 etapas')).toBeVisible()
  await shot(customer, 'enviado')
  const sent = await root`select note from public.orders where establishment_id = ${place.id}`
  expect(sent.map((o) => o.note)).toEqual(['Sem gelo'])
  const cookie = (await customerDevice.cookies()).find((c) => c.name === 'praia_delivery')!
  expect([cookie.httpOnly, cookie.sameSite, cookie.path]).toEqual([true, 'Lax', new URL(link!).pathname])

  // Outro aparelho com o endereço do pedido não vê nada dele.
  const stranger = await open(await device(browser))
  await stranger.goto(customer.url())
  await expect(stranger.getByRole('heading', { name: 'Pedido não encontrado' })).toBeVisible()
  await expect(stranger.getByText('Ana')).toHaveCount(0)

  // A equipe prepara; o pedido pronto segue em Entregas.
  await owner.goto(`/e/${place.id}/pedidos`)
  await expect(owner.getByTestId('ticket-1')).toContainText('Paga na entrega')
  await shot(owner.getByTestId('ticket-1'), 'cartao')
  await owner.getByRole('button', { name: 'Preparar: pedido 1' }).click()
  await owner.getByRole('button', { name: 'Pronto: pedido 1, Cozinha' }).click()
  await owner.getByRole('button', { name: 'Pronto: pedido 1, Bar' }).click()
  await expect(owner.getByRole('link', { name: 'Entregar o pedido 1' }).first()).toBeVisible()
  await expect(customer.getByText('3 de 5 etapas')).toBeVisible({ timeout: 20_000 })

  // O entregador entra e já cai em Entregas.
  const courierDevice = await device(browser, STORE)
  const courier = await open(courierDevice)
  await signIn(courier, courierUser.username)
  await courier.goto('/')
  await expect(courier).toHaveURL(new RegExp(`/e/${place.id}/entregas$`))
  await expect(courier.getByRole('link', { name: 'Pedidos' })).toHaveCount(0)
  const notFound = await courierDevice.request.get(`/e/${place.id}/pedidos`)
  expect(notFound.status()).toBe(404)
  await expect(courier.getByText('Troco para R$ 100,00: leve R$ 25,00')).toBeVisible()
  await shot(courier.getByTestId('delivery-1'), 'pronto')
  await courier.getByRole('button', { name: 'Eu levo o pedido 1' }).click()
  await expect(courier.getByText('Localização ligada')).toBeVisible({ timeout: 20_000 })
  await expect(courier.getByRole('link', { name: 'Rota' })).toHaveAttribute('href', /destination=-14\.28/)

  // O cliente e o dono acompanham sem recarregar.
  await expect(customer.getByText(/O entregador está a \d+ m/)).toBeVisible({ timeout: 20_000 })
  await expect(customer.getByRole('region', { name: 'Mapa da entrega' }).locator('.map-pin-courier')).toBeVisible()
  await expect(customer.locator('body')).not.toContainText(courierUser.username)
  await shot(customer, 'rastreio')
  await shot(customer.locator('main'), 'rastreio2')
  await owner.goto(`/e/${place.id}/entregas`)
  await expect(owner.getByTestId('delivery-1')).toContainText(`Com ${courierUser.username}`)
  await expect(owner.locator('.map-pin-courier')).toBeVisible()
  await shot(courier, 'entregador')
  await shot(courier.getByTestId('delivery-1'), 'entregador2')
  await courierDevice.setGeolocation({ latitude: HOME.latitude + 0.0005, longitude: HOME.longitude })
  await expect(customer.getByText('Seu pedido está chegando!')).toBeVisible({ timeout: 25_000 })

  await courier.getByRole('button', { name: 'Pedido 1 entregue, Dinheiro' }).click()
  await expect(courier.getByTestId('done-1')).toBeVisible()
  await expect(customer.getByText('5 de 5 etapas')).toBeVisible({ timeout: 20_000 })
  await expect(customer.getByRole('region', { name: 'Mapa da entrega' })).toHaveCount(0)
  const [gone] = await root`select courier_lat, lat from public.deliveries where establishment_id = ${place.id}`
  expect(gone).toEqual({ courier_lat: null, lat: null })
  expect(errors.filter((e) => !e.includes('404') && !e.includes('ERR_INTERNET_DISCONNECTED'))).toEqual([])
})

test('endereço digitado com CEP, localização negada e área de entrega', async ({ browser }) => {
  const place = await newPlace()
  const [e] = await root`update public.establishments set delivery_enabled = true, delivery_radius_m = 1000, lat = ${STORE.latitude}, lng = ${STORE.longitude}
    where id = ${place.id} returning queue_code`
  const [c] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'x') returning id`
  await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${place.id}, ${c.id}, 'Isca', 4000)`
  const url = `/delivery/${e.queue_code}`

  const away = await (await device(browser, { latitude: -14.5, longitude: -39 })).newPage()
  await away.goto(url)
  await away.getByRole('button', { name: 'Adicionar Isca' }).click()
  await away.getByRole('button', { name: /1 item/ }).last().click()
  await away.getByRole('button', { name: 'Onde estou' }).click()
  await expect(away.getByText('Este lugar fica fora da área de entrega.')).toBeVisible()
  await expect(away.getByRole('button', { name: 'Enviar pedido' })).toBeDisabled()

  const page = await (await device(browser)).newPage()
  await page.goto(url)
  await page.getByRole('button', { name: 'Adicionar Isca' }).click()
  await page.reload()
  await page.getByRole('button', { name: /1 item/ }).last().click()
  await page.getByRole('button', { name: 'Onde estou' }).click()
  await expect(page.getByText('A localização está bloqueada')).toBeVisible()
  await page.getByRole('button', { name: 'Digitar endereço' }).click()
  await page.route('**/cep', (route) => route.fulfill({ json: { address: { street: 'Rua do Porto', district: 'Centro', city: 'Itacaré, BA' } } }))
  await page.getByLabel('CEP').fill('45530000')
  await expect(page.getByLabel('Rua')).toHaveValue('Rua do Porto')
  await page.getByLabel('Número').fill('12')
  await page.getByLabel('Nome').fill('Rui')
  await page.getByLabel('WhatsApp').fill('73 98888-0000')
  await page.getByRole('button', { name: 'Enviar pedido' }).click()
  await expect(page.getByText('Rua do Porto, 12, Centro, Itacaré, BA. CEP 45530-000')).toBeVisible()
  await page.getByRole('link', { name: 'Voltar ao cardápio' }).click()
  await expect(page.getByRole('link', { name: /Acompanhar o pedido 1/ })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

  await page.goto(`/delivery/${'0'.repeat(32)}`)
  await expect(page.getByRole('heading', { name: 'Este endereço não vale mais' })).toBeVisible()
})

/** Entrega de R$ 40,00 já na rua com o entregador; com `pix`, há um Pix dela em aberto. */
async function onTheStreet(level: 'online' | 'completa', pix = true) {
  const place = await newPlace()
  await root`update public.establishments set delivery_enabled = true where id = ${place.id}`
  const [c] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${place.id}, ${c.id}, 'Isca', 4000) returning id`
  await root`insert into public.payment_accounts (establishment_id, mp_user_id, access_token, refresh_token, expires_at, connected_by)
    values (${place.id}, '9001', 'cifrado', 'cifrado', now() + interval '90 days', ${place.user.id})`
  await protectPayments(place.id, level)
  const courierUser = await addStaff(place.id, 'courier')
  const [{ queue_code: code }] = await root`select queue_code from public.establishments where id = ${place.id}`
  const hash = randomUUID()
  const dest = { name: 'Ana', whatsapp: '5573999990000', address: 'Rua do Porto, 12', pay: 'online' }
  const [{ r: made }] = await root`select private.place_delivery(${code}, ${hash}, ${randomUUID()}::uuid, ${root.json(dest)},
    ${root.json([{ productId: product.id, quantity: 1, optionIds: [] }])}, '') as r`
  let charge = ''
  if (pix) {
    const [{ r }] = await root`select private.start_charge(${hash}, 1, 'pix', ${made.id}::uuid, 4000) as r`
    charge = r.id
    await root`select private.move_charge(${charge}, 'waiting_pix', 'send', null, ${`ORD-${charge}`}, 'codigo-do-pix')`
  }
  await root`update public.orders set status = 'ready' where id = ${made.id}`
  await root`update public.deliveries set status = 'out', courier_id = ${courierUser.id}, left_at = now() where order_id = ${made.id}`
  const [{ tab_id: tab }] = await root`select tab_id from public.orders where id = ${made.id}`
  const screen = async (browser: Browser, username: string) => {
    const page = await (await device(browser)).newPage()
    await signIn(page, username)
    await page.goto(`/e/${place.id}/entregas`)
    return page
  }
  return { place, charge, tab: tab as string, courierUser, screen }
}

const methods = (card: Locator) => card.getByRole('button', { name: /^Pedido 1 entregue/ })
const WITH_DEBT = 'Entregar com pendência'

test('no nível online, o entregador é avisado, recebe como hoje e não tem como cancelar o Pix', async ({ browser }) => {
  const { place, charge, courierUser, screen } = await onTheStreet('online')
  const courier = await screen(browser, courierUser.username)
  const card = courier.getByTestId('delivery-1')
  await expect(card).toContainText('Pagamento online em verificação. Não cobre de novo: fale com um responsável')
  await expect(card).toContainText('Peça a um responsável para cancelar este Pix')
  await expect(card.getByRole('button', { name: /Cancelar Pix/ })).toHaveCount(0)
  await expect(methods(card)).toHaveCount(3)
  expect(await courier.content()).not.toContain('codigo-do-pix')
  expect(await courier.content()).not.toContain(charge)

  const waiter = await screen(browser, (await addStaff(place.id, 'waiter')).username)
  await expect(methods(waiter.getByTestId('delivery-1'))).toHaveCount(3)
  await expect(waiter.getByRole('button', { name: WITH_DEBT })).toHaveCount(0)

  const owner = await screen(browser, place.user.username)
  await expect(owner.getByTestId('delivery-1').getByRole('button', { name: 'Cancelar Pix de R$ 40,00' })).toBeVisible()
  await expect(methods(owner.getByTestId('delivery-1'))).toHaveCount(3)
  await expect(owner.getByRole('button', { name: WITH_DEBT })).toHaveCount(0)
  expect(await owner.content()).not.toContain('codigo-do-pix')
})

test('em completa, não há como receber o que está em confirmação, e só dono ou gerente entrega com pendência', async ({ browser }) => {
  const { place, tab, courierUser, screen } = await onTheStreet('completa')
  const courier = await screen(browser, courierUser.username)
  const waiter = await screen(browser, (await addStaff(place.id, 'waiter')).username)
  for (const page of [courier, waiter]) {
    const card = page.getByTestId('delivery-1')
    await expect(card).toContainText('Pagamento online em confirmação. Não cobre de novo')
    await expect(card).toContainText('Peça ajuda ao dono ou gerente')
    await expect(methods(card)).toHaveCount(0)
    await expect(card).not.toContainText('Recebi')
    await expect(card.getByRole('button', { name: /Cancelar Pix|Entregar com pendência/ })).toHaveCount(0)
    // Continua podendo desistir da entrega.
    await expect(card.getByRole('button', { name: 'Não consegui entregar o pedido 1' })).toBeVisible()
  }
  await expect(courier.getByTestId('delivery-1')).not.toContainText('Disponível')

  const owner = await screen(browser, place.user.username)
  const card = owner.getByTestId('delivery-1')
  await expect(card.getByRole('button', { name: 'Cancelar Pix de R$ 40,00' })).toBeVisible()
  await expect(methods(card)).toHaveCount(0)
  await card.getByRole('button', { name: WITH_DEBT }).click()
  const dialog = owner.getByRole('dialog', { name: 'Entregar o pedido 1 com pendência?' })
  await expect(dialog).toContainText('R$ 40,00')
  await dialog.getByLabel('Justificativa').fill('Cliente mostrou o Pix no celular')
  await dialog.getByRole('button', { name: 'Confirmar entrega' }).click()
  await expect(owner.getByTestId('done-1')).toBeVisible()
  expect(Array.from(await root`select action, cents from public.money_actions where tab_id = ${tab}`))
    .toEqual([{ action: 'delivery.with_debt', cents: 4000 }])
  expect(await root`select 1 from public.payments where tab_id = ${tab}`).toHaveLength(0)
})

for (const level of ['online', 'completa'] as const) {
  test(`em ${level}, o saldo por estorno na entrega aparece em separado, com quem falar antes de cobrar`, async ({ browser }) => {
    const { place, tab, courierUser, screen } = await onTheStreet(level, false)
    const courier = await screen(browser, courierUser.username)
    const card = courier.getByTestId('delivery-1')
    const balance = (scope: Locator) => scope.getByRole('group', { name: 'Saldo por estorno' })
    // Sem cobrança em aberto nem saldo por estorno, recebe na porta como hoje.
    await expect(methods(card)).toHaveCount(3)
    await expect(balance(card)).toHaveCount(0)
    await expect(card).not.toContainText('Pagamento online')

    await root`update public.tabs set refund_due_cents = 1000 where id = ${tab}`
    await courier.reload()
    await expect(balance(card)).toContainText('R$ 10,00')
    await expect(balance(card)).toContainText('Fale com o dono ou gerente antes de cobrar')
    await expect(card.getByRole('button', { name: WITH_DEBT })).toHaveCount(0)
    const waiter = await screen(browser, (await addStaff(place.id, 'waiter')).username)
    await expect(balance(waiter.getByTestId('delivery-1'))).toContainText('Fale com o dono ou gerente antes de cobrar')
    await expect(waiter.getByRole('button', { name: WITH_DEBT })).toHaveCount(0)

    const owner = await screen(browser, place.user.username)
    await expect(balance(owner.getByTestId('delivery-1'))).toContainText('R$ 10,00')
    await expect(owner.getByTestId('delivery-1').getByRole('button', { name: WITH_DEBT })).toBeVisible()
  })
}
