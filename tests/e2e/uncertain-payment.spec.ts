/**
 * Telas do cliente sem segunda cobrança (T32 da SPEC pagamentos-duplicados-mercado-pago: UI-01, UI-02, UI-06,
 * UI-07 e UI-10), com o Mercado Pago simulado.
 */
import { expect, test, type Browser, type Page } from '@playwright/test'
import { fakeMercadoPago } from '../fake-mercado-pago'
import { connectMercadoPago, customerTab, newPlace, openTable, protectPayments, root, sendOrder, signIn } from './helpers'

test.describe.configure({ timeout: 150_000 })

type Fake = Awaited<ReturnType<typeof fakeMercadoPago>>

const FAKE_SDK = `window.MercadoPago = class {
  bricks() { return { create: async (name, id, settings) => {
    const button = document.createElement('button')
    button.type = 'button'; button.textContent = 'Pagar no formulário de teste'
    button.onclick = () => settings.callbacks.onSubmit({ token: 'tok_teste_123', payment_method_id: 'master', payer: { identification: { type: 'CPF', number: '123.456.789-09' } } }, { paymentTypeId: 'credit_card' }).catch(() => {})
    document.getElementById(id).append(button)
    settings.callbacks.onReady()
    return { unmount: () => button.remove() }
  } } }
}`

/** Barraca com a conta conectada, uma mesa e um pedido de R$ 40,00. */
async function setup(browser: Browser, level: 'online' | null = 'online') {
  const place = await newPlace()
  await root`update public.establishments set service_percent = 0 where id = ${place.id}`
  const [category] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'x') returning id`
  await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${place.id}, ${category.id}, 'Isca', 4000)`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${place.id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${place.id}, ${sector.id}, 'table', '7') returning qr_token`
  await connectMercadoPago(await (await browser.newContext()).newPage(), place)
  if (level) await protectPayments(place.id, level)

  const customer = async () => {
    const page = await (await browser.newContext()).newPage()
    await page.route('https://sdk.mercadopago.com/js/v2', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_SDK }))
    await openTable(page, `/q/${spot.qr_token}`)
    return page
  }
  const first = await customer()
  await first.getByRole('button', { name: 'Adicionar Isca' }).click()
  await sendOrder(first)
  await customerTab(first, 'Conta')
  return { place, customer, first }
}

const bill = (page: Page) => page.getByRole('region', { name: /^(Sua conta|Conta da mesa)$/ })

/** Nenhum caminho para cobrar de novo pelo celular. */
async function noOnline(page: Page) {
  await expect(bill(page).getByRole('button', { name: 'Pix', exact: true })).toHaveCount(0)
  await expect(bill(page).getByRole('button', { name: 'Cartão', exact: true })).toHaveCount(0)
}

async function payByCard(page: Page) {
  await bill(page).getByRole('button', { name: 'Cartão', exact: true }).click()
  await bill(page).getByRole('button', { name: 'Pagar no formulário de teste' }).click()
}

async function withFake(run: (mp: Fake) => Promise<void>) {
  const mp = await fakeMercadoPago()
  try {
    await run(mp)
  } finally {
    await mp.close()
  }
}

test('cartão em análise: recarregar mantém o aviso, voltar não reabre e a recusa libera com o motivo', async ({ browser }) => {
  await withFake(async (mp) => {
    const { first } = await setup(browser)
    mp.state.card = 'review'
    await payByCard(first)
    await expect(bill(first).getByText('Cartão em análise, R$ 40,00')).toBeVisible()
    await noOnline(first)
    await expect(bill(first).getByRole('button', { name: 'Voltar' })).toHaveCount(0)
    await first.reload()
    await expect(bill(first).getByText('Cartão em análise, R$ 40,00')).toBeVisible()
    await expect(bill(first)).toContainText('chame o garçom')
    await noOnline(first)

    mp.set(mp.orders[0], 'failed', 'failed')
    await expect(bill(first).getByText('O último pagamento foi recusado.', { exact: false })).toBeVisible({ timeout: 40_000 })
    await expect(bill(first).getByRole('button', { name: 'Pix', exact: true })).toBeEnabled()
  })
})

test('envio sem resposta: a tela diz que não sabe e não oferece Pix nem cartão', async ({ browser }) => {
  await withFake(async (mp) => {
    const { place, first } = await setup(browser)
    mp.state.send = [{ status: 500 }]
    await bill(first).getByRole('button', { name: 'Pix', exact: true }).click()
    await expect(bill(first).getByText('Pagamento sem confirmação, R$ 40,00')).toBeVisible()
    await noOnline(first)
    await first.reload()
    await expect(bill(first).getByText('Pagamento sem confirmação, R$ 40,00')).toBeVisible()
    await noOnline(first)

    // Depois do prazo, a cobrança vai para resolução manual e a tela continua sem cobrar.
    await root`update public.online_charges set created_at = now() - interval '1 hour', expires_at = now() - interval '30 minutes'
      where establishment_id = ${place.id}`
    await first.reload()
    await expect(bill(first).getByText('precisa ser conferido por um responsável', { exact: false })).toBeVisible()
    await noOnline(first)
  })
})

test('Pix aguardando: voltar não cancela, o cancelamento não confirmado não reabre e o vencido tem motivo próprio', async ({ browser }) => {
  await withFake(async (mp) => {
    const { place, first } = await setup(browser)
    await bill(first).getByRole('button', { name: 'Pix', exact: true }).click()
    await expect(bill(first).getByAltText('QR Code do Pix')).toBeVisible()
    await bill(first).getByRole('button', { name: 'Voltar' }).click()
    await expect(bill(first).getByText('Voltar não cancela o Pix.', { exact: false })).toBeVisible()
    await expect(bill(first)).toContainText('chame o dono ou gerente')
    await noOnline(first)
    await bill(first).getByRole('button', { name: 'Ver o Pix' }).click()
    await expect(bill(first).getByAltText('QR Code do Pix')).toBeVisible()

    // O responsável tenta cancelar e o Mercado Pago não confirma.
    const owner = await (await browser.newContext()).newPage()
    await signIn(owner, place.user.username)
    const [charge] = await root`select id from public.online_charges where establishment_id = ${place.id}`
    mp.state.cancel = [{ status: 500 }]
    const answer = await owner.request.post(`/e/${place.id}/pagamentos/acao`, {
      data: { kind: 'cancel-pix', id: charge.id, reason: 'Cliente quer pagar de outro jeito' }, headers: { Origin: 'http://localhost:3000' },
    })
    expect(await answer.json()).toEqual({ result: 'waiting' })
    await first.reload()
    await expect(bill(first).getByAltText('QR Code do Pix')).toBeVisible()
    await noOnline(first)

    mp.set(mp.orders[0], 'canceled', 'expired')
    await expect(bill(first).getByText('O último pagamento venceu sem ser pago.', { exact: false })).toBeVisible({ timeout: 40_000 })
    await expect(bill(first).getByRole('button', { name: 'Pix', exact: true })).toBeEnabled()
    expect(mp.orders).toHaveLength(1)
  })
})

test('outra pessoa pagando: sugere só o disponível, recusa R$ 20,01 e não diz quem', async ({ browser }) => {
  await withFake(async (mp) => {
    const { customer, first } = await setup(browser)
    await bill(first).getByLabel('Valor a pagar').fill('2000')
    await bill(first).getByRole('button', { name: 'Pix', exact: true }).click()
    await expect(bill(first).getByAltText('QR Code do Pix')).toBeVisible()

    const second = await customer()
    await customerTab(second, 'Conta')
    const amount = bill(second).getByLabel('Valor a pagar')
    await expect(amount).toHaveValue(/20,00/)
    await expect(bill(second).getByText('Há outro pagamento em confirmação nesta mesa.', { exact: false })).toContainText('chame o garçom')
    await amount.fill('2001')
    await expect(bill(second).getByText('O máximo é R$ 20,00.')).toBeVisible()
    await expect(bill(second).getByRole('button', { name: 'Pix', exact: true })).toBeDisabled()
    const forced = await second.request.post('/mesa/pagar', { data: { kind: 'pix', cents: 2001 }, headers: { Origin: 'http://localhost:3000' } })
    expect(await forced.json()).toEqual({ result: 'changed' })
    await bill(second).getByRole('button', { name: 'Dividir a conta' }).click()
    await expect(amount).toHaveValue(/10,00/)
    await expect(bill(second)).not.toContainText('de Ana')

    // O resto também fica reservado: sem valor disponível, só a explicação.
    await amount.fill('2000')
    await bill(second).getByRole('button', { name: 'Pix', exact: true }).click()
    await expect(bill(second).getByAltText('QR Code do Pix')).toBeVisible()
    const third = await customer()
    await customerTab(third, 'Conta')
    await expect(bill(third).getByText('não sobra valor para pagar agora', { exact: false })).toContainText('chame o garçom')
    await noOnline(third)
    expect(mp.orders).toHaveLength(2)
  })
})

test('com a proteção desligada, voltar do Pix reabre as formas de pagar e o cliente não cancela', async ({ browser }) => {
  await withFake(async (mp) => {
    const { first } = await setup(browser, null)
    await bill(first).getByRole('button', { name: 'Pix', exact: true }).click()
    await expect(bill(first).getByAltText('QR Code do Pix')).toBeVisible()
    await expect(bill(first).getByRole('button', { name: /Cancelar/ })).toHaveCount(0)
    await bill(first).getByRole('button', { name: 'Voltar' }).click()
    await expect(bill(first).getByRole('button', { name: 'Pix', exact: true })).toBeEnabled()
    await expect(bill(first).getByRole('button', { name: 'Cartão', exact: true })).toBeEnabled()
    expect(mp.requests.filter((r) => r.url.endsWith('/cancel'))).toEqual([])
  })
})

test('segundo aparelho vincula pelo código, vê só a parcela e não cobra de novo', async ({ browser }) => {
  await withFake(async (mp) => {
    const { customer, first } = await setup(browser)
    await bill(first).getByLabel('Valor a pagar').fill('2000')
    await bill(first).getByRole('button', { name: 'Pix', exact: true }).click()
    await expect(bill(first).getByAltText('QR Code do Pix')).toBeVisible()
    await bill(first).getByRole('button', { name: 'Continuar em outro aparelho' }).click()
    const shown = bill(first).getByTestId('link-code')
    await expect(shown).toBeVisible()
    await expect(bill(first)).toContainText(/Vale até \d\d:\d\d, para um só aparelho/)
    const old = (await shown.textContent())!
    await expect(bill(first)).toContainText('Gerar outro faz este deixar de valer.')
    await bill(first).getByRole('button', { name: 'Gerar outro código' }).click()
    await expect(shown).not.toHaveText(old)
    const code = (await shown.textContent())!

    const second = await customer()
    const addresses: string[] = []
    second.on('request', (request) => addresses.push(request.url()))
    await customerTab(second, 'Conta')
    await expect(bill(second).getByText('Há outro pagamento em confirmação nesta mesa.', { exact: false })).toContainText('código de vínculo')
    await bill(second).getByRole('button', { name: 'Tenho o código do outro aparelho' }).click()
    const field = bill(second).getByLabel('Código do outro aparelho')
    await field.fill(old)
    await bill(second).getByRole('button', { name: 'Ligar este aparelho' }).click()
    await expect(bill(second).getByText('Código não aceito.', { exact: false })).toBeVisible()
    await field.fill(code.toLowerCase())
    await bill(second).getByRole('button', { name: 'Ligar este aparelho' }).click()

    // O mesmo Pix, sem outra forma de pagar e sem o que não é da parcela.
    await expect(bill(second).getByAltText('QR Code do Pix')).toBeVisible()
    await expect(bill(second).getByText('Pix de R$ 20,00')).toBeVisible()
    await noOnline(second)
    await expect(bill(second).getByRole('button', { name: /Continuar em outro aparelho|Gerar outro código|Cancelar/ })).toHaveCount(0)
    const again = await second.request.post('/mesa/pagar', { data: { kind: 'card', cents: 2000, token: 'tok_teste_123', method: 'master', type: 'credit_card' }, headers: { Origin: 'http://localhost:3000' } })
    expect(await again.json()).toEqual({ result: 'waiting' })
    expect(mp.orders).toHaveLength(1)
    await expect(bill(first).getByText('Outro aparelho foi ligado a este pagamento.')).toBeVisible({ timeout: 40_000 })
    await expect(shown).toHaveCount(0)

    const plain = code.replaceAll('-', '')
    expect(addresses.filter((url) => url.toUpperCase().includes(plain.slice(8)) || url.toUpperCase().includes(code.slice(10)))).toEqual([])
  })
})

test('quem gerou o código é avisado dos erros e do limite do pagamento', async ({ browser }) => {
  await withFake(async (mp) => {
    const { place, first } = await setup(browser)
    mp.state.card = 'review'
    await payByCard(first)
    await bill(first).getByRole('button', { name: 'Continuar em outro aparelho' }).click()
    await expect(bill(first).getByTestId('link-code')).toBeVisible()

    await root`update private.intent_codes set errors = 5, invalidated_at = now() where establishment_id = ${place.id}`
    await expect(bill(first).getByText('O código foi cancelado depois de 5 tentativas erradas.', { exact: false })).toBeVisible({ timeout: 40_000 })
    await expect(bill(first).getByTestId('link-code')).toHaveCount(0)

    await root`insert into private.intent_code_tries (session_id, intent_id)
      select i.session_id, i.id from public.payment_intents i cross join generate_series(1, 15) where i.establishment_id = ${place.id}`
    await bill(first).getByRole('button', { name: 'Gerar outro código' }).click()
    await expect(bill(first).getByText('Muitas tentativas erradas neste pagamento.', { exact: false })).toBeVisible()
    await expect(bill(first).getByTestId('link-code')).toHaveCount(0)
  })
})
