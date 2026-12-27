/**
 * Ações que mexem em dinheiro são de dono ou gerente (T16 da SPEC pagamentos-duplicados-mercado-pago):
 * a rota CT-07 e as telas. As respostas do Mercado Pago são cobertas em `tests/db/pix-cancel.test.ts`.
 */
import { randomUUID } from 'node:crypto'
import { expect, test, type Browser } from '@playwright/test'
import { addStaff, newPlace, root, signIn } from './helpers'

const ORIGIN = { Origin: 'http://localhost:3000' }
const REASON = 'Cliente desistiu do pedido'

/** Mesa 3 com um pedido aguardando confirmação e um recebimento parcial em dinheiro. */
async function setup(browser: Browser) {
  const place = await newPlace()
  const [category] = await root`insert into public.categories (establishment_id, name) values (${place.id}, 'x') returning id`
  const [product] = await root`insert into public.products (establishment_id, category_id, name, price_cents, station) values (${place.id}, ${category.id}, 'Isca', 4000, 'kitchen') returning id`
  const [sector] = await root`insert into public.sectors (establishment_id, name) values (${place.id}, 'Areia') returning id`
  const [spot] = await root`insert into public.spots (establishment_id, sector_id, kind, label) values (${place.id}, ${sector.id}, 'table', '3') returning qr_token`
  const hash = randomUUID()
  await root`select private.open_customer_session(${spot.qr_token}, ${hash}, ${null})`
  await root`select private.identify_customer(${hash}, 'Ana', '5573999990000')`
  await root`select private.place_order(${hash}, ${randomUUID()}::uuid, ${root.json([{ productId: product.id, quantity: 1, optionIds: [] }])}, '')`
  const [order] = await root`select id, tab_id from public.orders where establishment_id = ${place.id}`
  await root`insert into public.payments (establishment_id, tab_id, method, amount_cents, request_key, created_by)
    values (${place.id}, ${order.tab_id}, 'cash', 1000, ${randomUUID()}, ${place.user.id})`
  const screen = async (role: 'owner' | 'manager' | 'waiter' | 'cashier') => {
    const page = await (await browser.newContext()).newPage()
    await signIn(page, role === 'owner' ? place.user.username : (await addStaff(place.id, role)).username)
    return page
  }
  const status = async () => (await root`select status from public.orders where id = ${order.id}`)[0].status
  const voided = async () => (await root`select voided_at is not null as v from public.payments where establishment_id = ${place.id}`)[0].v
  return { place, order: order.id as string, screen, status, voided }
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
