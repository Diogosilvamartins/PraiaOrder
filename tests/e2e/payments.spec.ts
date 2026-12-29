/**
 * Ações que mexem em dinheiro são de dono ou gerente (T16 e T20 da SPEC pagamentos-duplicados-mercado-pago):
 * a rota CT-07, as telas e a tela Pagamentos. As respostas do Mercado Pago são cobertas em `tests/db/pix-cancel.test.ts`
 * e `tests/db/payment-resolve.test.ts`. Só os testes do aviso de pagamento em verificação (T34) conectam a conta.
 * No fim, o nível de proteção na tela da Plataforma (T38) e as métricas com o nível `completa` (T58).
 */
import { randomUUID } from 'node:crypto'
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { fakeMercadoPago } from '../fake-mercado-pago'
import { addStaff, connectMercadoPago, newPlace, newUser, openTable, protectPayments, root, signIn } from './helpers'

const ORIGIN = { Origin: 'http://localhost:3000' }
const REASON = 'Cliente desistiu do pedido'

/** Mesa 3 com um pedido aguardando confirmação e um recebimento parcial em dinheiro (dispensável). */
async function setup(browser: Browser, partial = true) {
  const place = await newPlace()
  const [category] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents, station) values (${place.id}, ${category.id}, 'Isca', 4000, 'kitchen') returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${place.id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${place.id}, ${sector.id}, 'table', '3') returning qr_token`
  const qr = spot.qr_token as string
  const hash = randomUUID()
  await root`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`
  await root`select private.identify_customer(${hash}, 'Ana', '5573999990000')`
  await root`select private.place_order(${hash}, ${randomUUID()}::uuid, ${root.json([{ productId: product.id, quantity: 1, optionIds: [] }])}, '')`
  const [order] = await root`select id, tab_id from public.orders where establishment_id = ${place.id}`
  if (partial) await root`insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by)
    values (${place.id}, ${order.tab_id}, 'cash', 1000, ${randomUUID()}, ${place.user.id})`
  const screen = async (role: 'owner' | 'manager' | 'waiter' | 'cashier') => {
    const page = await (await browser.newContext()).newPage()
    await signIn(page, role === 'owner' ? place.user.username : (await addStaff(place.id, role)).username)
    return page
  }
  const status = async () => (await root`select status from public.orders where id = ${order.id}`)[0].status
  const voided = async () => (await root`select voided_at is not null as v from public.payments where establishment_id = ${place.id}`)[0].v
  return { place, qr, order: order.id as string, tab: order.tab_id as string, screen, status, voided }
}

test('a ação de cancelar Pix só vale pela própria página, para dono e gerente', async ({ browser, request }) => {
  const { place, screen } = await setup(browser)
  const url = `/e/${place.id}/pagamentos/acao`
  const data = { kind: 'cancel-pix', id: randomUUID(), reason: REASON }
  const anonymous = await request.post(url, { data, headers: ORIGIN, maxRedirects: 0 })
  expect(anonymous.status()).not.toBe(200)
  const owner = await screen('owner')
  expect((await owner.request.post(url, { data, headers: { Origin: 'https://outro.site' } })).status()).toBe(403)
  const answer = async (page: typeof owner, body: object = data) => (await page.request.post(url, { data: body, headers: ORIGIN })).json()
  expect(await answer(owner)).toEqual({ result: 'stale' })
  expect(await answer(owner, { ...data, cents: 1 })).toEqual({ result: 'bad' })
  for (const role of ['waiter', 'cashier'] as const) expect(await answer(await screen(role))).toEqual({ result: 'forbidden' })
})

test('caixa e garçom não têm como cancelar nem desfazer, e são orientados a chamar a gestão', async ({ browser }) => {
  const { place, screen, status, voided } = await setup(browser)
  const waiter = await screen('waiter')
  await waiter.goto(`/e/${place.id}/pedidos`)
  await expect(waiter.getByText('Para recusar, chame o dono ou gerente.')).toBeVisible()
  await expect(waiter.getByRole('button', { name: /^Recusar/ })).toHaveCount(0)
  await root`update public.orders set status = 'preparing' where establishment_id = ${place.id}`
  await root`update public.order_items set progress = 'preparing' where establishment_id = ${place.id}`
  await waiter.reload()
  await waiter.getByRole('button', { name: 'Ver o pedido 1' }).click()
  const detail = waiter.getByRole('dialog', { name: 'Pedido 1' })
  await expect(detail).toContainText('Para cancelar o pedido, chame o dono ou gerente.')
  await expect(detail.getByRole('button', { name: 'Cancelar pedido' })).toHaveCount(0)

  const cashier = await screen('cashier')
  await cashier.goto(`/e/${place.id}/comandas`)
  await cashier.getByText('Ver itens e recebimentos').click()
  await expect(cashier.getByText('Para desfazer um recebimento, chame o dono ou gerente.')).toBeVisible()
  await expect(cashier.getByRole('button', { name: 'Desfazer' })).toHaveCount(0)
  expect(await status()).toBe('preparing')
  expect(await voided()).toBe(false)
})

test('dono e gerente autorizam com justificativa, e o gerente fora do limite é mandado ao dono', async ({ browser }) => {
  const { place, order, screen, status, voided } = await setup(browser)
  await root`update public.orders set created_at = now() - interval '2 days' where id = ${order}`
  const manager = await screen('manager')
  await manager.goto(`/e/${place.id}/pedidos`)
  await manager.getByRole('button', { name: /^Recusar o pedido 1/ }).click()
  const refused = manager.getByRole('dialog', { name: 'Recusar o pedido 1?' })
  await refused.getByLabel('Justificativa').fill(REASON)
  await refused.getByRole('button', { name: 'Confirmar' }).click()
  await expect(refused.getByRole('alert')).toHaveText('Você não pode fazer isso agora. Chame o dono.')
  expect(await status()).toBe('pending')

  const owner = await screen('owner')
  await owner.goto(`/e/${place.id}/comandas`)
  await owner.getByText('Ver itens e recebimentos').click()
  await owner.getByRole('button', { name: 'Desfazer' }).click()
  const undo = owner.getByRole('dialog', { name: /Desfazer o recebimento/ })
  await undo.getByLabel('Justificativa').fill('curta')
  await undo.getByRole('button', { name: 'Confirmar' }).click()
  await expect(undo).toBeVisible()
  expect(await voided()).toBe(false)
  await undo.getByLabel('Justificativa').fill('Lançado na mesa errada')
  await undo.getByRole('button', { name: 'Confirmar' }).click()
  await expect(undo).toBeHidden()
  await expect.poll(voided).toBe(true)

  await owner.goto(`/e/${place.id}/pedidos`)
  await owner.getByRole('button', { name: /^Recusar o pedido 1/ }).click()
  const reject = owner.getByRole('dialog', { name: 'Recusar o pedido 1?' })
  await reject.getByLabel('Justificativa').fill(REASON)
  await reject.getByRole('button', { name: 'Confirmar' }).click()
  await expect.poll(status).toBe('cancelled')
})

/** O recebimento de R$ 10,00 do `setup` e um cartão de R$ 30,00 enviado há 10 min sem resposta. */
async function lostCharge(browser: Browser, partial = true) {
  const base = await setup(browser, partial)
  const est = base.place.id
  await root`update public.establishments set service_percent = 0 where id = ${est}`
  await root`update public.orders set status = 'preparing' where id = ${base.order}`
  const [{ tab_id: tab }] = await root`select tab_id from public.orders where id = ${base.order}`
  // Com parcela, como o app grava hoje: sem ela a cobrança conta como antiga, e o aviso é outro.
  const [{ id }] = await root`with intent as (
      insert into public.payment_intents (establishment_id, tab_id, session_id, amount_cents)
      select ${est}, ${tab}, s.id, 3000 from public.customer_sessions s where s.establishment_id = ${est}
      returning id, session_id)
    insert into public.online_charges
      (establishment_id, tab_id, session_id, amount_cents, kind, status, state, state_at, created_at, qr_code, intent_id)
    select ${est}, ${tab}, intent.session_id, 3000, 'card', 'creating', 'uncertain', now() - interval '10 minutes',
      now() - interval '10 minutes', 'CODIGO-PIX-SECRETO', intent.id from intent returning id`
  const charge = async () => (await root`select status, state from public.online_charges where id = ${id}`)[0]
  return { ...base, id: id as string, tab: tab as string, charge }
}

const EVIDENCE = 'Extrato de hoje, linha das 14h'

test('dono vê o aviso, concilia e decide na tela Pagamentos', async ({ browser }) => {
  const { place, screen, charge, id } = await lostCharge(browser)
  const owner = await screen('owner')
  await owner.goto(`/e/${place.id}`)
  await owner.getByRole('link', { name: /1 cobrança para resolver/ }).click()
  const card = owner.getByRole('listitem', { name: 'Cobrança de Mesa 3 (Areia)' })
  await expect(card).toContainText('R$ 30,00')
  await expect(card).toContainText('Cartão')
  await expect(card).toContainText('Sem resposta do Mercado Pago')
  await card.getByText('Ver histórico').click()
  await expect(card).toContainText('prazo vencido')
  expect(await owner.content()).not.toContain('CODIGO-PIX-SECRETO')
  // Cabe na largura do celular.
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

  await card.getByRole('button', { name: 'Conciliar agora' }).click()
  await expect(owner.getByRole('status').filter({ hasText: 'Nada foi consultado agora' })).toBeVisible()

  await card.getByRole('button', { name: 'Não foi cobrado' }).click()
  const dialog = owner.getByRole('dialog', { name: 'Marcar R$ 30,00 como não cobrado?' })
  const line = (label: string) => dialog.getByRole('row', { name: new RegExp(`^${label}`) }).getByRole('cell')
  await expect(line('Pago')).toHaveText(['R$ 10,00', 'R$ 10,00'])
  await expect(line('Reservado')).toHaveText(['R$ 30,00', 'R$ 0,00'])
  await expect(line('Disponível')).toHaveText(['R$ 0,00', 'R$ 30,00'])
  await expect(dialog).toContainText('Não digite número de cartão nem documento')
  await dialog.getByLabel('Justificativa').fill('CPF 123.456.789-09 conferido')
  await dialog.getByLabel('Referência da evidência').fill(EVIDENCE)
  await dialog.getByRole('button', { name: 'Confirmar decisão' }).click()
  await expect(dialog.getByRole('alert')).toContainText('sem número de cartão ou documento')
  expect((await charge()).state).toBe('uncertain')

  await dialog.getByLabel('Justificativa').fill('Não aparece no extrato do Mercado Pago')
  await dialog.getByRole('button', { name: 'Confirmar decisão' }).click()
  await expect(owner.getByRole('status').filter({ hasText: 'Decisão registrada' })).toBeVisible()
  await expect(owner.getByText('Nenhuma cobrança para resolver')).toBeVisible()
  expect(await charge()).toMatchObject({ status: 'ended', state: 'not_charged' })
  expect(Array.from(await root`select action, evidence from public.money_actions where charge_id = ${id}`))
    .toEqual([{ action: 'charge.not_charged', evidence: EVIDENCE }])
  await expect(owner.getByRole('link', { name: /para resolver/ })).toHaveCount(0)
})

test('com análise confirmada, o gerente só pode marcar como cobrado e a tela diz o motivo', async ({ browser }) => {
  const { place, screen, charge, id, tab } = await lostCharge(browser)
  await root`update public.online_charges set confirmed_state = 'in_review' where id = ${id}`
  const manager = await screen('manager')
  await manager.goto(`/e/${place.id}/pagamentos`)
  const card = manager.getByRole('listitem', { name: 'Cobrança de Mesa 3 (Areia)' })
  await expect(card).toContainText('o Mercado Pago confirmou que este pagamento está em análise')
  await expect(card.getByRole('button', { name: 'Não foi cobrado' })).toHaveCount(0)
  await card.getByRole('button', { name: 'Foi cobrado' }).click()
  const dialog = manager.getByRole('dialog', { name: 'Marcar R$ 30,00 como cobrado?' })
  await dialog.getByLabel('Justificativa').fill('Consta como pago no extrato')
  await dialog.getByLabel('Referência da evidência').fill(EVIDENCE)
  await dialog.getByRole('button', { name: 'Confirmar decisão' }).click()
  await expect(manager.getByText('Nenhuma cobrança para resolver')).toBeVisible()
  expect((await charge()).state).toBe('approved')
  expect(Array.from(await root`select amount_cents from public.payments where tab_id = ${tab} and charge_id = ${id}`))
    .toEqual([{ amount_cents: 3000 }])
})

test('garçom e caixa não veem o aviso nem a área, e a tela responde 404', async ({ browser }) => {
  const { place, screen } = await lostCharge(browser)
  for (const role of ['waiter', 'cashier'] as const) {
    const page = await screen(role)
    const feed = page.waitForResponse((r) => r.url().endsWith('/novidades'))
    await page.goto(`/e/${place.id}`)
    await feed
    await expect(page.getByRole('link', { name: /Pagamentos|para resolver/ })).toHaveCount(0)
    expect((await page.goto(`/e/${place.id}/pagamentos`))!.status()).toBe(404)
  }
})

test('o dono libera a mesa com pendência, e a mesa recebe nova ocupação sem dados da anterior', async ({ browser }) => {
  const { place, screen, tab } = await lostCharge(browser)
  // Os R$ 10,00 em dinheiro e os R$ 30,00 sem resposta cobrem a comanda inteira: não há o que receber.
  const owner = await screen('owner')
  await owner.goto(`/e/${place.id}/comandas`)
  const open = owner.getByRole('listitem', { name: 'Comanda de Mesa 3 (Areia)' })
  await open.getByRole('button', { name: 'Liberar com pendência' }).click()
  const dialog = owner.getByRole('dialog', { name: 'Liberar Mesa 3 (Areia) com pendência?' })
  await expect(dialog).toContainText('R$ 30,00')
  await expect(dialog).not.toContainText(/cortesia|cancel/i)
  await expect(dialog.getByLabel('Referência da evidência (opcional)')).not.toHaveAttribute('required', '')
  await dialog.getByLabel('Justificativa').fill('Cliente saiu com o cartão sem resposta')
  await dialog.getByRole('button', { name: 'Liberar mesa' }).click()
  const pending = owner.getByRole('region', { name: 'Encerradas com pendência' })
  await expect(pending.getByRole('listitem', { name: 'Pendência de Mesa 3 (Areia)' })).toContainText('Pendência de R$ 30,00')
  await expect(open).toHaveCount(0)
  await expect(owner.getByRole('button', { name: 'Reabrir' })).toHaveCount(0)

  // Nova ocupação na mesma mesa.
  const [spot] = await root`select qr_token from public.spots where establishment_id = ${place.id}`
  const hash = randomUUID()
  await root`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`
  await root`select private.identify_customer(${hash}, 'Bia', '5573999990001')`
  const [product] = await root`select id from public.products where establishment_id = ${place.id}`
  await root`select private.place_order(${hash}, ${randomUUID()}::uuid, ${root.json([{ productId: product.id, quantity: 1, optionIds: [] }])}, '')`
  await owner.reload()
  await expect(open).toContainText('Falta R$ 40,00')
  await expect(open).not.toContainText('já pago')
  await expect(open.getByRole('button', { name: 'Liberar com pendência' })).toHaveCount(0)

  await owner.goto(`/e/${place.id}/pagamentos`)
  const debts = owner.getByRole('region', { name: 'Pendências abertas' })
  await expect(debts).toContainText('Mesa 3 (Areia)')
  await expect(debts).toContainText('R$ 30,00')
  await expect(debts).toContainText('sem evidência')
  await expect(owner.getByRole('region', { name: 'Excedentes', exact: true })).toContainText('Nenhuma')
  // Com a cobrança ainda sem resultado, não há baixa nem recebimento.
  await expect(debts).toContainText('Resolva a cobrança antes')
  await expect(debts.getByRole('button')).toHaveCount(0)
  expect((await root`select status from public.tabs where id = ${tab}`)[0].status).toBe('closed')
})

test('o dono reverte uma decisão, e a cobrança volta para a lista', async ({ browser }) => {
  const { place, screen, charge, id } = await lostCharge(browser)
  await root`update public.online_charges set status = 'ended', state = 'not_charged' where id = ${id}`
  await root`insert into public.money_actions (establishment_id, tab_id, charge_id, action, actor_id, actor_role, reason, evidence, cents, values_before, values_after)
    select establishment_id, tab_id, id, 'charge.not_charged', ${place.user.id}, 'owner', 'Não aparece no extrato', ${EVIDENCE}, amount_cents, '{}', '{}'
    from public.online_charges where id = ${id}`
  const owner = await screen('owner')
  await owner.goto(`/e/${place.id}/pagamentos`)
  const decided = owner.getByRole('listitem', { name: 'Decisão sobre Mesa 3 (Areia)' })
  await expect(decided).toContainText('Não cobrado')
  await decided.getByRole('button', { name: 'Reverter' }).click()
  const dialog = owner.getByRole('dialog', { name: 'Reverter a decisão sobre R$ 30,00?' })
  await expect(dialog.getByRole('row', { name: /^Reservado/ }).getByRole('cell')).toHaveText(['R$ 0,00', 'R$ 30,00'])
  await dialog.getByLabel('Justificativa').fill('Conferi o extrato errado')
  await dialog.getByLabel('Referência da evidência').fill(EVIDENCE)
  await dialog.getByRole('button', { name: 'Confirmar reversão' }).click()
  await expect(owner.getByRole('status').filter({ hasText: 'Decisão revertida' })).toBeVisible()
  await expect(owner.getByRole('listitem', { name: 'Cobrança de Mesa 3 (Areia)' })).toBeVisible()
  await expect(decided).toHaveCount(0)
  expect(await charge()).toMatchObject({ status: 'creating', state: 'uncertain' })
})

/** A comanda do `setup`, fechada devendo os R$ 30,00, como a liberação da mesa deixa. */
async function owing(browser: Browser) {
  const base = await setup(browser)
  const { place, tab } = base
  await root`update public.establishments set service_percent = 0 where id = ${place.id}`
  await root`update public.tabs set status = 'closed', closed_at = now() where id = ${tab}`
  const [{ id: debt }] = await root`insert into public.tab_debts (establishment_id, tab_id) values (${place.id}, ${tab}) returning id`
  await root`insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, actor_id, actor_role, reason)
    values (${place.id}, ${debt}, ${tab}, 'released', 3000, ${place.user.id}, 'owner', 'Cliente saiu sem pagar')`
  const actions = async () => Array.from(await root`select action from public.money_actions where tab_id = ${tab} order by created_at`).map((a) => a.action)
  return { ...base, actions }
}

const cells = (dialog: Locator, label: string) => dialog.getByRole('row', { name: new RegExp(`^${label}`) }).getByRole('cell')

async function justify(dialog: Locator, button: string) {
  await dialog.getByLabel('Justificativa').fill('Conferido com o responsável do turno')
  await dialog.getByLabel('Referência da evidência').fill(EVIDENCE)
  await dialog.getByRole('button', { name: button }).click()
}

test('baixa como prejuízo, com a classificação escolhida na hora, recuperação em parte e reversões', async ({ browser }) => {
  const { place, screen, actions } = await owing(browser)
  const owner = await screen('owner')
  await owner.goto(`/e/${place.id}/pagamentos`)
  const open = owner.getByRole('listitem', { name: 'Pendência de Mesa 3 (Areia)' })
  await open.getByRole('button', { name: 'Dar baixa' }).click()
  const dialog = owner.getByRole('dialog', { name: 'Dar baixa em R$ 30,00?' })
  await expect(dialog).toContainText('não conta como recebido')
  await expect(dialog).toContainText('valor que o cliente deixou de pagar')
  await expect(dialog).toContainText('a casa decidiu não cobrar')
  for (const radio of await dialog.getByRole('radio').all()) await expect(radio).not.toBeChecked()
  await expect(cells(dialog, 'Prejuízo')).toHaveText(['R$ 0,00', '—'])
  // Sem classificação nada é enviado.
  await justify(dialog, 'Confirmar baixa')
  await expect(dialog).toBeVisible()
  expect(await actions()).toEqual([])
  await dialog.getByRole('radio', { name: /^Prejuízo/ }).check()
  await expect(cells(dialog, 'Pendente')).toHaveText(['R$ 30,00', 'R$ 0,00'])
  await expect(cells(dialog, 'Prejuízo')).toHaveText(['R$ 0,00', 'R$ 30,00'])
  await dialog.getByRole('button', { name: 'Confirmar baixa' }).click()

  const lost = owner.getByRole('listitem', { name: 'Baixa de Mesa 3 (Areia)' })
  await expect(lost).toContainText('Prejuízo de R$ 30,00')
  await expect(open).toHaveCount(0)
  // Cabe na largura do celular.
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

  await lost.getByRole('button', { name: 'Registrar recuperação' }).click()
  const recover = owner.getByRole('dialog', { name: 'Registrar recuperação de Mesa 3 (Areia)' })
  await recover.getByLabel('Valor recebido (R$)').fill('12,00')
  await recover.getByLabel('Forma de recebimento').selectOption('pix')
  await expect(cells(recover, 'Prejuízo')).toHaveText(['R$ 30,00', 'R$ 18,00'])
  await expect(cells(recover, 'Recebido')).toHaveText(['R$ 10,00', 'R$ 22,00'])
  await justify(recover, 'Confirmar recebimento')
  await expect(lost).toContainText('Prejuízo de R$ 18,00')

  await lost.getByRole('button', { name: 'Reverter recebimento de R$ 12,00' }).click()
  const unreceive = owner.getByRole('dialog', { name: 'Reverter o recebimento de R$ 12,00?' })
  await expect(cells(unreceive, 'Prejuízo')).toHaveText(['R$ 18,00', 'R$ 30,00'])
  await expect(cells(unreceive, 'Recebido')).toHaveText(['R$ 22,00', 'R$ 10,00'])
  await justify(unreceive, 'Confirmar reversão')
  await expect(lost).toContainText('Prejuízo de R$ 30,00')

  await lost.getByRole('button', { name: 'Reverter baixa de R$ 30,00' }).click()
  const undo = owner.getByRole('dialog', { name: 'Reverter a baixa de R$ 30,00?' })
  await expect(cells(undo, 'Pendente')).toHaveText(['R$ 0,00', 'R$ 30,00'])
  await expect(cells(undo, 'Prejuízo')).toHaveText(['R$ 30,00', 'R$ 0,00'])
  await justify(undo, 'Confirmar reversão')
  await expect(open).toContainText('R$ 30,00')
  await open.getByText('Ver histórico').click()
  await expect(open).toContainText('Baixa revertida')
  expect(await actions()).toEqual(['debt.write_off', 'debt.receive', 'debt.reverted', 'debt.reverted'])
})

test('o gerente baixa como cortesia, que não aceita recuperação na mão', async ({ browser }) => {
  const { place, screen, actions } = await owing(browser)
  const manager = await screen('manager')
  await manager.goto(`/e/${place.id}/pagamentos`)
  await manager.getByRole('listitem', { name: 'Pendência de Mesa 3 (Areia)' }).getByRole('button', { name: 'Dar baixa' }).click()
  const dialog = manager.getByRole('dialog', { name: 'Dar baixa em R$ 30,00?' })
  await dialog.getByRole('radio', { name: /^Cortesia/ }).check()
  await expect(cells(dialog, 'Cortesia')).toHaveText(['R$ 0,00', 'R$ 30,00'])
  await expect(cells(dialog, 'Recebido')).toHaveText(['R$ 10,00', 'R$ 10,00'])
  await justify(dialog, 'Confirmar baixa')
  const written = manager.getByRole('listitem', { name: 'Baixa de Mesa 3 (Areia)' })
  await expect(written).toContainText('Cortesia de R$ 30,00')
  await expect(written.getByRole('button', { name: 'Registrar recuperação' })).toHaveCount(0)
  await expect(written.getByRole('button', { name: 'Reverter baixa de R$ 30,00' })).toBeVisible()
  expect(await actions()).toEqual(['debt.write_off'])
})

test('devolução em parte e destinação do excedente em contestação, e a reversão da devolução', async ({ browser }) => {
  const { place, screen, tab, id } = await lostCharge(browser)
  // R$ 10,00 do `setup` e mais R$ 40,00 em dinheiro numa comanda de R$ 40,00, com o cartão não cobrado.
  await root`update public.online_charges set status = 'ended', state = 'not_charged' where id = ${id}`
  const [{ id: payment }] = await root`insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by)
    values (${place.id}, ${tab}, 'cash', 4000, ${randomUUID()}, ${place.user.id}) returning id`
  await root`insert into public.charge_disputes (establishment_id, tab_id, charge_id, payment_id, cents, status)
    values (${place.id}, ${tab}, ${id}, ${payment}, 3000, 'in_process')`
  const owner = await screen('owner')
  await owner.goto(`/e/${place.id}/pagamentos`)
  const card = owner.getByRole('listitem', { name: 'Excedente de Mesa 3 (Areia)' })
  await expect(card).toContainText('R$ 10,00 a mais')
  await expect(card).toContainText('em contestação')

  await card.getByRole('button', { name: 'Registrar devolução' }).click()
  const back = owner.getByRole('dialog', { name: 'Registrar devolução de Mesa 3 (Areia)' })
  await expect(back).toContainText('em contestação')
  await expect(back.getByLabel('Meio da devolução')).toHaveValue('')
  await expect(back.getByLabel('Valor (R$)')).toHaveValue('')
  await back.getByLabel('Valor (R$)').fill('4,00')
  await back.getByLabel('Meio da devolução').selectOption('cash')
  await back.getByLabel('Data da devolução').fill('2026-01-10')
  await expect(cells(back, 'Sem desfecho')).toHaveText(['R$ 10,00', 'R$ 6,00'])
  await expect(cells(back, 'Devolvido')).toHaveText(['R$ 0,00', 'R$ 4,00'])
  await justify(back, 'Confirmar devolução')
  await expect(card).toContainText('R$ 6,00 a mais')

  await card.getByRole('button', { name: 'Registrar destinação autorizada' }).click()
  const destined = owner.getByRole('dialog', { name: 'Registrar destinação autorizada de Mesa 3 (Areia)' })
  await expect(destined).toContainText('O nome e o WhatsApp informados na mesa não são autorização')
  await destined.getByLabel('Valor (R$)').fill('6,00')
  await destined.getByLabel('Destinação', { exact: true }).fill('Gorjeta para a equipe')
  await destined.getByLabel('Como o cliente autorizou').fill('Disse no balcão que deixava o troco')
  await destined.getByLabel('Data da autorização').fill('2026-01-10')
  await expect(cells(destined, 'Destinado')).toHaveText(['R$ 0,00', 'R$ 6,00'])
  await justify(destined, 'Confirmar destinação')
  await expect(owner.getByRole('region', { name: 'Excedentes', exact: true })).toContainText('Nenhuma')

  await card.getByRole('button', { name: 'Reverter devolução de R$ 4,00' }).click()
  const undo = owner.getByRole('dialog', { name: 'Reverter a devolução de R$ 4,00?' })
  await expect(cells(undo, 'Sem desfecho')).toHaveText(['R$ 0,00', 'R$ 4,00'])
  await expect(cells(undo, 'Devolvido')).toHaveText(['R$ 4,00', 'R$ 0,00'])
  await justify(undo, 'Confirmar reversão')
  await expect(card).toContainText('R$ 4,00 a mais')
  expect(Array.from(await root`select action from public.money_actions where tab_id = ${tab} order by created_at`).map((a) => a.action))
    .toEqual(['excess.returned', 'excess.destined', 'excess.reverted'])
})

/** A mesma comanda, com a proteção ligada e um Pix de R$ 20,00 em aberto, gerado pelo celular do cliente. */
async function withPix(browser: Browser) {
  const base = await setup(browser)
  await connectMercadoPago(await (await browser.newContext()).newPage(), base.place)
  await protectPayments(base.place.id, 'online')
  const customer = await (await browser.newContext()).newPage()
  await openTable(customer, `/q/${base.qr}`)
  const answer = await customer.request.post('/mesa/pagar', { data: { kind: 'pix', cents: 2000 }, headers: ORIGIN })
  expect(await answer.json()).toEqual({ result: 'ok' })
  return base
}

const tabCard = (page: Page) => page.getByRole('listitem', { name: 'Comanda de Mesa 3 (Areia)' })
const notice = (page: Page | Locator) => page.getByRole('group', { name: 'Pagamento online em verificação' })

test('caixa e garçom veem o aviso, não cancelam o Pix, e o caixa ainda recebe no nível online', async ({ browser }) => {
  const mp = await fakeMercadoPago()
  try {
    const { place, tab, screen } = await withPix(browser)
    for (const role of ['waiter', 'cashier'] as const) {
      const page = await screen(role)
      await page.goto(`/e/${place.id}/comandas`)
      const seen = notice(tabCard(page))
      await expect(seen).toContainText('TotalR$ 40,00')
      await expect(seen).toContainText('PagoR$ 10,00')
      await expect(seen).toContainText('ReservadoR$ 20,00')
      await expect(seen).toContainText('DisponívelR$ 10,00')
      await expect(seen).toContainText('Receber o valor reservado pode cobrar o cliente 2 vezes.')
      await expect(seen).toContainText('Para cancelar este Pix, chame o dono ou gerente.')
      await expect(page.getByRole('button', { name: /Cancelar Pix/ })).toHaveCount(0)
      expect(await page.content()).not.toContain('00020126PIX')
      if (role === 'waiter') continue
      // O PDV mostra o mesmo aviso, na lista de mesas a receber e na venda para a mesa.
      await page.goto(`/e/${place.id}/pdv`)
      await page.getByRole('button', { name: /^Mesas a receber/ }).click()
      const sheet = page.getByRole('dialog', { name: 'Mesas e valores a receber' })
      await sheet.getByText('Mesa 3 (Areia)').click()
      await expect(notice(sheet)).toContainText('ReservadoR$ 20,00')
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: 'Vender Isca' }).click()
      await page.getByLabel('Para quem').selectOption({ label: 'Mesa 3, comanda aberta' })
      await expect(notice(page.getByRole('region', { name: 'Venda' }))).toContainText('DisponívelR$ 10,00')
      // A sugestão não muda, e o recebimento não é recusado.
      await page.goto(`/e/${place.id}/comandas`)
      await expect(tabCard(page)).toContainText('Receber R$ 30,00')
      page.on('dialog', (dialog) => void dialog.accept())
      await tabCard(page).getByRole('button', { name: 'Receber em pix de Mesa 3 (Areia)' }).click()
      await expect.poll(async () => Number((await root`select coalesce(sum(amount_cents), 0) as paid from public.payments where tab_id = ${tab}`)[0].paid)).toBe(4000)
    }
  } finally {
    await mp.close()
  }
})

test('o dono cancela o Pix com justificativa, e sem confirmação o aviso continua', async ({ browser }) => {
  const mp = await fakeMercadoPago()
  try {
    const { place, screen } = await withPix(browser)
    const owner = await screen('manager')
    await owner.goto(`/e/${place.id}/comandas`)
    const seen = notice(tabCard(owner))
    await seen.getByRole('button', { name: 'Cancelar Pix de R$ 20,00' }).click()
    const dialog = owner.getByRole('dialog', { name: 'Cancelar o Pix de R$ 20,00 de Mesa 3 (Areia)?' })
    // Sem justificativa nada é enviado.
    await dialog.getByRole('button', { name: 'Confirmar' }).click()
    expect(mp.requests.filter((r) => r.url.endsWith('/cancel'))).toEqual([])

    mp.state.cancel = [{ status: 500 }]
    await dialog.getByLabel('Justificativa').fill(REASON)
    await dialog.getByRole('button', { name: 'Confirmar' }).click()
    await expect(dialog.getByText('Cancelamento não confirmado. O valor continua reservado.')).toBeVisible()
    await dialog.getByRole('button', { name: 'Voltar' }).click()
    await expect(seen).toContainText('ReservadoR$ 20,00')
    await expect(seen).toContainText('Cancelamento não confirmado. O valor continua reservado.')
    await owner.reload()
    await expect(seen).toContainText('ReservadoR$ 20,00')

    // A conciliação espaça as tentativas; a de cancelar não.
    await seen.getByRole('button', { name: 'Cancelar Pix de R$ 20,00' }).click()
    await dialog.getByLabel('Justificativa').fill(REASON)
    await dialog.getByRole('button', { name: 'Confirmar' }).click()
    await expect(owner.getByText('Pix cancelado. O valor foi liberado.')).toBeVisible()
    await expect(notice(tabCard(owner))).toHaveCount(0)
  } finally {
    await mp.close()
  }
})

const receiving = (scope: Page | Locator) => scope.getByText(/^Receber R\$|^Receber \.\.\./)
const paidCents = async (tab: string) =>
  Number((await root`select coalesce(sum(amount_cents), 0) as paid from public.payments where tab_id = ${tab} and voided_at is null`)[0].paid)

test('com R$ 30,00 reservados em R$ 40,00, o nível online mantém a sugestão e completa sugere só o disponível', async ({ browser }) => {
  const { place, screen, tab } = await lostCharge(browser, false)
  await protectPayments(place.id, 'online')
  const cashier = await screen('cashier')
  await cashier.goto(`/e/${place.id}/comandas`)
  await expect(receiving(tabCard(cashier))).toHaveText('Receber R$ 40,00 em:')
  await expect(notice(tabCard(cashier))).toContainText('Receber o valor reservado pode cobrar o cliente 2 vezes.')

  await protectPayments(place.id, 'completa')
  await cashier.reload()
  const card = tabCard(cashier)
  const seen = cashier.getByRole('group', { name: 'Pagamento online em confirmação' })
  for (const value of ['TotalR$ 40,00', 'PagoR$ 0,00', 'ReservadoR$ 30,00', 'DisponívelR$ 10,00']) await expect(seen).toContainText(value)
  await expect(seen).not.toContainText('pode cobrar o cliente 2 vezes')
  await expect(seen).toContainText('O valor reservado não pode ser recebido')
  await expect(receiving(card)).toHaveText('Receber R$ 10,00 em:')
  await card.getByRole('button', { name: 'Metade' }).click()
  await expect(receiving(card)).toHaveText('Receber R$ 5,00 em:')

  // Acima do disponível a tela explica a recusa e nada é enviado.
  await card.getByRole('button', { name: 'Outro valor' }).click()
  await card.getByLabel('Valor recebido').fill('10,01')
  await card.getByRole('button', { name: 'Receber em pix de Mesa 3 (Areia)' }).click()
  await expect(card.getByRole('alert')).toHaveText('R$ 30,00 estão em pagamento online em confirmação. Receba até R$ 10,00.')
  await expect(card).not.toContainText(/cortesia|cancele o item|cancelar item/i)
  expect(await paidCents(tab)).toBe(0)

  // A mesma conta nas mesas a receber do PDV.
  await cashier.goto(`/e/${place.id}/pdv`)
  await cashier.getByRole('button', { name: /^Mesas a receber/ }).click()
  const sheet = cashier.getByRole('dialog', { name: 'Mesas e valores a receber' })
  await sheet.getByText('Mesa 3 (Areia)').click()
  await expect(receiving(sheet)).toHaveText('Receber R$ 10,00 em:')
  cashier.on('dialog', (dialog) => void dialog.accept())
  await sheet.getByRole('button', { name: 'Receber em pix de Mesa 3 (Areia)' }).click()
  await expect.poll(() => paidCents(tab)).toBe(1000)
  // Sobrou só o reservado: não há o que receber.
  await expect(sheet).toContainText('Não há valor a receber agora')
  await expect(sheet.getByRole('button', { name: /^Receber em/ })).toHaveCount(0)
})

for (const level of ['online', 'completa'] as const) {
  test(`em ${level}, o saldo por estorno fica em separado, fora da sugestão, com as opções de dono e gerente`, async ({ browser }) => {
    const { place, screen, tab } = await setup(browser)
    await root`update public.establishments set service_percent = 0 where id = ${place.id}`
    await root`update public.orders set status = 'preparing' where establishment_id = ${place.id}`
    await root`update public.tabs set refund_due_cents = 1000 where id = ${tab}`
    await protectPayments(place.id, level)
    const balance = (scope: Page | Locator) => scope.getByRole('group', { name: 'Saldo por estorno' })

    const cashier = await screen('cashier')
    await cashier.goto(`/e/${place.id}/comandas`)
    await expect(balance(tabCard(cashier))).toContainText('R$ 10,00')
    await expect(balance(tabCard(cashier))).toContainText('chame o dono ou gerente')
    await expect(receiving(tabCard(cashier))).toHaveText('Receber R$ 20,00 em:')
    await expect(tabCard(cashier).getByRole('button', { name: /saldo por estorno/ })).toHaveCount(0)

    const manager = await screen('manager')
    await manager.goto(`/e/${place.id}/pdv`)
    await manager.getByRole('button', { name: 'Vender Isca' }).click()
    await manager.getByLabel('Para quem').selectOption({ label: 'Mesa 3, comanda aberta' })
    await expect(balance(manager.getByRole('region', { name: 'Venda' }))).toContainText('R$ 10,00')
    await manager.goto(`/e/${place.id}/comandas`)
    const card = tabCard(manager)
    await balance(card).getByRole('button', { name: 'Receber o saldo por estorno' }).click()
    await expect(receiving(card)).toHaveText('Receber R$ 10,00 em:')

    // Só o saldo por estorno em aberto: nada é sugerido, e dá para liberar a mesa sem cortesia nem cancelamento.
    await root`update public.tabs set refund_due_cents = 3000 where id = ${tab}`
    await manager.reload()
    await expect(receiving(card)).toHaveText('Receber ... em:')
    await expect(balance(card)).toContainText('R$ 30,00')
    await card.getByRole('button', { name: 'Liberar com pendência' }).click()
    const dialog = manager.getByRole('dialog', { name: 'Liberar Mesa 3 (Areia) com pendência?' })
    await expect(dialog).toContainText('R$ 30,00 ficam como pendência.')
    await expect(dialog).not.toContainText(/pagamento online|cortesia|cancel/i)
  })
}

test('o admin vê as contagens dos avisos do Mercado Pago, sem valor nem estabelecimento, e o dono não', async ({ browser, page }) => {
  const place = await newPlace()
  const boss = await newUser()
  await root`insert into public.platform_admins (user_id) values (${boss.id})`
  await root`delete from private.webhook_rejects`
  await root`delete from private.payment_notices`
  await root`insert into private.webhook_rejects (window_start, rejected, writes, at_least) values
    (date_trunc('hour', now(), 'UTC'), 1234, 60, true), (date_trunc('hour', now(), 'UTC') - interval '2 hours', 7, 2, false),
    (date_trunc('hour', now(), 'UTC') - interval '3 days', 999, 1, false)`
  await root`insert into private.payment_notices (order_id) values ('ORD-SEM-COBRANCA-1'), ('ORD-SEM-COBRANCA-2')`

  await signIn(page, boss.username)
  await page.goto('/plataforma')
  const notices = page.getByRole('region', { name: 'Avisos do Mercado Pago' })
  await expect(notices).toContainText('Autênticos sem cobrança correspondente: 2.')
  await expect(notices.getByRole('listitem')).toHaveCount(2)
  await expect(notices.getByRole('listitem').first()).toContainText(/: 1234 ou mais$/)
  await expect(notices.getByRole('listitem').last()).toContainText(/: 7$/)
  await expect(notices).not.toContainText(/R\$|ORD-|Barraca/)
  await expect(notices).not.toContainText(place.name)
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/avisos.png`, fullPage: true })

  const owner = await (await browser.newContext()).newPage()
  await signIn(owner, place.user.username)
  expect((await owner.goto('/plataforma'))?.status()).toBe(404)
  await expect(owner.getByText('Avisos do Mercado Pago')).toHaveCount(0)
  await root`delete from private.webhook_rejects`
  await root`delete from private.payment_notices`
})

test('o admin da plataforma vê o que falta, sobe o nível para online e desce', async ({ page }) => {
  const place = await newPlace()
  const boss = await newUser()
  await root`insert into public.platform_admins (user_id) values (${boss.id})`
  // O agendador é global: aqui ele não conclui há 10 dias.
  await root`update private.reconcile_runs set finished_at = now() - interval '10 days' where finished_at > now() - interval '10 days'`
  const level = async () => (await root`select level from public.payment_protection where establishment_id = ${place.id}`)[0]?.level ?? 'desligada'

  await signIn(page, boss.username)
  await page.goto(`/plataforma?q=${encodeURIComponent(place.name)}`)
  const panel = page.getByRole('region', { name: 'Proteção contra cobrança duplicada' })
  await expect(panel).toContainText('Avaliação controlada, ainda não pronta para produção')
  await expect(panel).toContainText('Falha do agendador')
  const row = page.getByTestId(`place-${place.name}`)
  await expect(row).toContainText('Proteção: desligada')
  await expect(row).toContainText('O agendador não concluiu uma execução no prazo esperado.')
  await expect(row).not.toContainText('a equipe ainda pode receber valor reservado')

  const raise = async () => {
    await row.getByText('Ligar o nível online').click()
    await row.getByLabel('A versão publicada já tem a proteção').check()
    await row.getByLabel('O inventário de cobranças antigas foi conferido').check()
    await row.getByRole('button', { name: 'Subir para online' }).click()
  }
  await raise()
  await expect(page.getByRole('status')).toContainText('Nível não alterado. O agendador não concluiu uma execução no prazo esperado.')
  expect(await level()).toBe('desligada')

  await root`insert into private.reconcile_runs (finished_at, result) values (now(), 'ok')`
  await page.reload()
  await expect(panel).toContainText(/Última execução do agendador: \d{2}\/\d{2}\/\d{4}.*concluída/)
  await expect(panel).not.toContainText('Falha do agendador')
  await raise()
  await expect(page.getByRole('status')).toHaveText('Salvo.')
  await expect(row).toContainText('Proteção: online')
  await expect(row).toContainText('No nível online, a equipe ainda pode receber valor reservado')
  await expect(row.getByText('Ligar o nível completa')).toBeVisible()
  expect(await level()).toBe('online')
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/protecao.png`, fullPage: true })

  page.once('dialog', (dialog) => void dialog.dismiss())
  await row.getByRole('button', { name: 'Desligar a proteção' }).click()
  expect(await level()).toBe('online')
  page.once('dialog', (dialog) => void dialog.accept())
  await row.getByRole('button', { name: 'Desligar a proteção' }).click()
  await expect(row).toContainText('Proteção: desligada')
  expect(await level()).toBe('desligada')
})

test('o admin sobe de online para completa, vê o agendador parado, e o dono vê os números em separado', async ({ browser, page }) => {
  const { place, tab, screen } = await setup(browser)
  await root`update public.establishments set service_percent = 0 where id = ${place.id}`
  await protectPayments(place.id, 'online')
  // R$ 10,00 recebidos e R$ 40,00 reservados numa conta de R$ 40,00.
  await root`insert into public.online_charges (establishment_id, tab_id, amount_cents, kind, status, state, created_at, state_at)
    values (${place.id}, ${tab}, 4000, 'card', 'creating', 'uncertain', now() - interval '2 hours', now() - interval '2 hours')`
  await root`update private.reconcile_runs set finished_at = now() - interval '10 days' where finished_at > now() - interval '10 days'`
  const boss = await newUser()
  await root`insert into public.platform_admins (user_id) values (${boss.id})`

  await signIn(page, boss.username)
  await page.goto(`/plataforma?q=${encodeURIComponent(place.name)}`)
  const panel = page.getByRole('region', { name: 'Proteção contra cobrança duplicada' })
  await expect(panel).toContainText('Falha do agendador: nenhuma execução concluída')
  await expect(panel).toContainText('Avaliação controlada, ainda não pronta para produção')
  const row = page.getByTestId(`place-${place.name}`)
  await expect(row).toContainText('Cobranças sem resultado: 1')
  await expect(row).toContainText('Comandas com pago + reservado acima do total: 1')
  await expect(row).not.toContainText(/R\$|Mesa 3/)

  await row.getByText('Ligar o nível completa').click()
  await row.getByLabel('A versão publicada já tem a proteção').check()
  await row.getByLabel('A lista de comandas com valor acima do total foi conferida com o dono').check()
  await row.getByRole('button', { name: 'Subir para completa' }).click()
  await expect(page.getByRole('status')).toHaveText('Salvo.')
  await expect(row).toContainText('Proteção: completa')
  await expect(panel).toContainText('Avaliação controlada, ainda não pronta para produção')

  for (const role of ['owner', 'manager'] as const) {
    const staff = await screen(role)
    await staff.goto(`/e/${place.id}/pagamentos`)
    const numbers = staff.getByRole('region', { name: 'Números da proteção' })
    await expect(numbers.getByRole('listitem').filter({ hasText: /^Prejuízo/ })).toHaveText('Prejuízo: 0R$ 0,00')
    await expect(numbers.getByRole('listitem').filter({ hasText: /^Cortesia/ })).toHaveText('Cortesia: 0R$ 0,00')
    await expect(numbers).toContainText('Sem resposta: 1')
    await expect(staff.getByRole('region', { name: 'Alertas abertos' })).toContainText('Cobranças antigas para conferir')
    const over = staff.getByRole('region', { name: 'Pago + reservado acima do total' })
    await expect(over).toContainText('Mesa 3 (Areia)')
    await expect(over).toContainText('R$ 10,00 acima')
    if (process.env.SHOTS) await staff.screenshot({ path: `${process.env.SHOTS}/metricas-${role}.png`, fullPage: true })
  }
})

test('o dono vê o dinheiro do período em linhas separadas, e o garçom não vê', async ({ browser }) => {
  const { place, tab, screen } = await owing(browser)
  const [{ id: debt }] = await root`select id from public.tab_debts where tab_id = ${tab}`
  // Dos R$ 30,00 devidos: R$ 8,00 em prejuízo, R$ 12,00 em cortesia e R$ 10,00 pendentes.
  for (const [category, cents] of [['prejuizo', 800], ['cortesia', 1200]] as const) {
    await root`insert into public.tab_debt_moves (establishment_id, debt_id, tab_id, kind, cents, written_off_cents, classification, actor_id, actor_role)
      values (${place.id}, ${debt}, ${tab}, 'written_off', ${-cents}, ${cents}, ${category}, ${place.user.id}, 'owner')`
  }
  const [{ id: charge }] = await root`insert into public.online_charges (establishment_id, tab_id, amount_cents, kind, status, state)
    values (${place.id}, ${tab}, 1000, 'card', 'paid', 'disputed') returning id`
  const [{ id: payment }] = await root`select id from public.payments where tab_id = ${tab}`
  await root`insert into public.charge_disputes (establishment_id, tab_id, charge_id, payment_id, cents, status)
    values (${place.id}, ${tab}, ${charge}, ${payment}, 500, 'in_process')`
  await root`insert into public.online_charges (establishment_id, tab_id, amount_cents, kind, status, state, review_reason)
    values (${place.id}, ${tab}, 700, 'card', 'ended', 'expired', 'dispute_unmatched')`

  const owner = await screen('owner')
  await owner.goto(`/e/${place.id}?periodo=hoje`)
  const block = owner.getByRole('region', { name: 'Dinheiro do período' })
  for (const [key, label, value] of [
    ['gross', 'Recebido bruto', 'R$ 10,00'], ['returned', 'Devolvido', 'R$ 0,00'], ['net', 'Recebido líquido', 'R$ 10,00'],
    ['disputed', 'Em contestação', 'R$ 5,00'], ['disputedToCheck', 'Contestação a conferir', 'a conferir'],
    ['excess', 'Excedente em aberto', 'R$ 0,00'], ['destined', 'Destinado com autorização', 'R$ 0,00'], ['pending', 'Pendente', 'R$ 10,00'],
    ['loss', 'Prejuízo', 'R$ 8,00'], ['recoveredLoss', 'Prejuízo recuperado', 'R$ 0,00'], ['lossNet', 'Prejuízo líquido', 'R$ 8,00'],
    ['courtesy', 'Cortesia', 'R$ 12,00'], ['recoveredCourtesy', 'Cortesia recuperada', 'R$ 0,00'], ['courtesyNet', 'Cortesia líquida', 'R$ 12,00'],
  ]) {
    const line = block.getByTestId(`money-${key}`)
    await expect(line.getByRole('term')).toContainText(label)
    await expect(line.getByRole('definition')).toHaveText(value)
  }
  await expect(block.getByTestId('money-disputed')).toContainText('ainda não é perda')
  if (process.env.SHOTS) await owner.screenshot({ path: `${process.env.SHOTS}/relatorio-dinheiro.png`, fullPage: true })

  const waiter = await screen('waiter')
  await waiter.goto(`/e/${place.id}?periodo=hoje`)
  await expect(waiter.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(waiter.getByRole('region', { name: 'Dinheiro do período' })).toHaveCount(0)
  await expect(waiter.getByText('Recebido bruto')).toHaveCount(0)
})

test('gerente solicita estorno Pix, dono confirma o valor e a tela mostra a conciliação', async ({ browser }) => {
  const mp = await fakeMercadoPago()
  try {
    const { place, screen } = await withPix(browser)
    const order = mp.orders[0]
    mp.pay(order)
    Object.assign(order, { transactions: { payments: [{ id: 'PAY', status: 'processed', amount: '20.00' }] } })
    await root`select private.move_charge(${order.external_reference}, 'approved', 'screen')`
    const url = `/e/${place.id}/pagamentos`
    const manager = await screen('manager')
    await manager.goto(url)
    await manager.getByText('Solicitar estorno', { exact: true }).click()
    await manager.getByRole('button', { name: 'Selecionar cobrança' }).click()
    await expect(manager.getByLabel('Valor total ou parcial')).toHaveValue('20,00')
    await manager.getByLabel('Motivo do estorno').fill(REASON)
    await manager.getByRole('button', { name: 'Enviar solicitação' }).click()
    await expect(manager.getByText('Aguardando o dono', { exact: true })).toBeVisible()
    await expect(manager.getByRole('button', { name: /Aprovar e devolver/ })).toHaveCount(0)
    const owner = await screen('owner')
    await owner.goto(url)
    await owner.getByLabel('Motivo da decisão').fill('Devolução integral autorizada')
    const approve = owner.getByRole('button', { name: /Aprovar e devolver.*20,00/ })
    owner.once('dialog', d => d.dismiss())
    await approve.click()
    expect(mp.requests.filter(r => r.url.endsWith('/refund'))).toHaveLength(0)
    owner.once('dialog', d => d.accept())
    await approve.click()
    await expect(owner.getByText('Estorno conciliado.', { exact: true })).toBeVisible()
    await owner.getByText('Histórico de estornos', { exact: true }).click()
    await expect(owner.getByText('Estorno conciliado', { exact: true })).toBeVisible()
    expect(mp.requests.filter(r => r.url.endsWith('/refund'))).toHaveLength(1)
  } finally {
    await mp.close()
  }
})
