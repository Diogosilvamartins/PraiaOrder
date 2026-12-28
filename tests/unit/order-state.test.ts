/** Mapa único de situações do Mercado Pago e erros do envio (SPEC pagamentos-duplicados-mercado-pago). */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCardOrder, createPixOrder, MercadoPagoError, orderState, searchOrders } from '@/features/online-payment/mercado-pago'
import { chargeState } from '@/features/online-payment/order-state'

vi.mock('@/env', () => ({ env: () => ({ MP_API_URL: 'http://mp.test', APP_URL: 'http://localhost' }) }))
afterEach(() => vi.unstubAllGlobals())

const TOKEN = 'APP_USR-123-token'
const charge = { id: 'c1', cents: 4001 }
const card = { token: 'tok_secreto_123', method: 'master', type: 'credit_card' as const, document: { type: 'CPF', number: '12345678909' } }
const order = { id: 'ORD1', external_reference: 'c1', total_amount: '40.01' }
const answer = (body: string, status = 200, headers: Record<string, string> = {}) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status, headers })))

describe('mapa de situações', () => {
  it.each([
    ['created', 'created', 'uncertain', 'uncertain'],
    ['created', undefined, 'uncertain', 'uncertain'],
    ['processing', 'in_process', 'in_review', 'in_review'],
    ['action_required', 'waiting_payment', 'waiting_pix', 'in_review'],
    ['action_required', 'waiting_transfer', 'waiting_pix', 'in_review'],
    ['action_required', 'waiting_capture', 'in_review', 'in_review'],
    ['action_required', 'waiting_retry', 'in_review', 'in_review'],
    ['processed', 'accredited', 'approved', 'approved'],
    ['processed', 'partially_refunded', 'partially_refunded', 'partially_refunded'],
    ['failed', 'failed', 'refused', 'refused'],
    ['failed', 'expired', 'expired', 'expired'],
    ['canceled', 'canceled', 'cancelled', 'cancelled'],
    ['canceled', 'canceled_transaction', 'cancelled', 'cancelled'],
    ['canceled', 'expired', 'expired', 'expired'],
    ['refunded', 'refunded', 'refunded', 'refunded'],
    ['refunded', undefined, 'refunded', 'refunded'],
    ['charged_back', 'in_process', 'disputed', 'disputed'],
    ['charged_back', 'settled', 'dispute_closed', 'dispute_closed'],
    ['charged_back', 'reimbursed', 'dispute_closed', 'dispute_closed'],
    // Fora da tabela: nada se conclui.
    ['processed', 'novo_detalhe', 'uncertain', 'uncertain'],
    ['processed', undefined, 'uncertain', 'uncertain'],
    ['failed', 'high_risk', 'uncertain', 'uncertain'],
    ['processing', 'outro', 'uncertain', 'uncertain'],
    ['expired', 'expired', 'uncertain', 'uncertain'],
    ['novo_status', 'accredited', 'uncertain', 'uncertain'],
    ['constructor', 'name', 'uncertain', 'uncertain'],
  ])('%s / %s: Pix %s, cartão %s', (status, detail, pix, onCard) => {
    expect(chargeState(status, detail, 'pix')).toBe(pix)
    expect(chargeState(status, detail, 'card')).toBe(onCard)
  })
})

describe('envio e consulta usam o mapa', () => {
  it('cartão em action_required é em análise', async () => {
    answer(JSON.stringify({ ...order, status: 'action_required', status_detail: 'waiting_payment' }), 201)
    expect(await createCardOrder(TOKEN, charge, card)).toEqual({ orderId: 'ORD1', state: 'in_review' })
  })
  it('Pix gerado fica aguardando, com o código', async () => {
    answer(JSON.stringify({ ...order, status: 'action_required', status_detail: 'waiting_transfer', transactions: { payments: [{ payment_method: { qr_code: 'PIX' } }] } }), 201)
    expect(await createPixOrder(TOKEN, charge)).toEqual({ orderId: 'ORD1', state: 'waiting_pix', code: 'PIX' })
  })
  it('a consulta devolve o estado do mapa', async () => {
    answer(JSON.stringify({ ...order, status: 'canceled', status_detail: 'canceled_transaction' }))
    expect(await orderState(TOKEN, { ...charge, orderId: 'ORD1', kind: 'card' })).toMatchObject({ state: 'cancelled' })
  })
})

describe('estorno e contestação', () => {
  const consult = () => orderState(TOKEN, { ...charge, orderId: 'ORD1', kind: 'card' })
  it('valor devolvido, conta recebedora e data de aprovação ficam nulos até a confirmação oficial (NC-12, P13)', async () => {
    answer(JSON.stringify({ ...order, status: 'processed', status_detail: 'partially_refunded', refunded_amount: '5.00', user_id: '9' }))
    expect(await consult()).toEqual({
      state: 'partially_refunded', detail: 'partially_refunded', orderId: 'ORD1', reference: 'c1', cents: 4001,
      refunded: null, account: null, approvedAt: null,
    })
  })
  it('contestação com valor ou referência diferentes é devolvida para a conferência, e não vira falha de consulta', async () => {
    answer(JSON.stringify({ ...order, external_reference: 'outra', total_amount: '45.00', status: 'charged_back', status_detail: 'settled' }))
    expect(await consult()).toMatchObject({ state: 'dispute_closed', detail: 'settled', reference: 'outra', cents: 4500 })
  })
  it('fora da contestação, valor diferente segue sendo falha', async () => {
    answer(JSON.stringify({ ...order, total_amount: '45.00', status: 'processed', status_detail: 'accredited' }))
    await expect(consult()).rejects.toThrow('não confere')
  })
})

const failure = async (run: () => Promise<unknown>) => {
  const error = await run().then(() => null, (e: unknown) => e)
  expect(error).toBeInstanceOf(MercadoPagoError)
  return error as MercadoPagoError
}
const SENSITIVE = /APP_USR|tok_secreto|12345678909|@|00020126/

describe('erros', () => {
  it.each([402, 409, 423, 429, 500])('http %i leva o código, e só 402 é recusa', async (status) => {
    answer(JSON.stringify({ errors: [{ code: 'fault', message: 'for ana@exemplo.com 00020126PIX 12345678909' }] }), status)
    const error = await failure(() => createPixOrder(TOKEN, charge))
    expect(error).toMatchObject({ status, refused: status === 402, retryAfter: undefined })
    expect(error.message).not.toMatch(SENSITIVE)
  })
  it('guarda o Retry-After em segundos', async () => {
    answer('{}', 429, { 'Retry-After': '30' })
    expect((await failure(() => createPixOrder(TOKEN, charge))).retryAfter).toBe(30)
  })
  it.each([
    ['não é JSON', `<html>${TOKEN} ana@exemplo.com 00020126PIX</html>`],
    ['não tem os campos', JSON.stringify({ token: TOKEN })],
    ['Pix sem código', JSON.stringify({ ...order, status: 'action_required', status_detail: 'waiting_transfer' })],
    ['é de outra cobrança', JSON.stringify({ ...order, external_reference: 'outra', status: 'processed', status_detail: 'accredited' })],
    ['tem outro valor', JSON.stringify({ ...order, total_amount: '0.01', status: 'processed', status_detail: 'accredited' })],
  ])('corpo em 201 que %s é erro sem prova', async (_, body) => {
    answer(body, 201)
    const error = await failure(() => createPixOrder(TOKEN, charge))
    expect(error).toMatchObject({ status: 201, refused: false })
    expect(error.message).not.toMatch(SENSITIVE)
  })
})

describe('busca paginada por referência', () => {
  const search = () => searchOrders(TOKEN, { ...charge, kind: 'pix', createdAt: new Date() })
  const page = (id: string, offset: number, total = 2) => Response.json({
    data: [{ ...order, id, status: 'processed', status_detail: 'accredited' }],
    paging: { total: String(total), total_pages: String(total), offset: String(offset), limit: '1' },
  })

  it('reúne duas aprovações em páginas diferentes para o banco decidir', async () => {
    const fetchPage = vi.fn().mockResolvedValueOnce(page('ORD1', 0)).mockResolvedValueOnce(page('ORD2', 1))
    vi.stubGlobal('fetch', fetchPage)
    expect((await search()).map((o) => o.orderId)).toEqual(['ORD1', 'ORD2'])
    const urls = fetchPage.mock.calls.map(([url]) => new URL(url))
    expect(urls.map((url) => url.searchParams.get('page'))).toEqual(['1', '2'])
    for (const url of urls) url.searchParams.delete('page')
    expect(urls[0].href).toBe(urls[1].href)
  })

  it.each([
    ['ordem repetida', () => page('ORD1', 1)],
    ['offset repetido', () => page('ORD2', 0)],
    ['total alterado', () => page('ORD2', 1, 3)],
    ['falha HTTP', () => new Response(null, { status: 500 })],
    ['sem paginação', () => Response.json({ data: [] })],
  ] as const)('não devolve resultado parcial com %s', async (_, second) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page('ORD1', 0)).mockResolvedValueOnce(second()))
    await expect(search()).rejects.toThrow()
  })

  it.each([0, 1])('aceita busca vazia com %i páginas', async (pages) => {
    answer(JSON.stringify({ data: [], paging: { total: 0, total_pages: pages, offset: 0, limit: 100 } }))
    expect(await search()).toEqual([])
  })
})

describe('prova de devolução parcial por ID', () => {
  const refund = { id: 'R1', transaction_id: 'P1', amount: '1.25', status: 'processed' }
  const read = async (refunds: unknown[], payments = [{ id: 'P1' }]) => {
    answer(JSON.stringify({ ...order, status: 'processed', status_detail: 'partially_refunded', transactions: { payments, refunds } }))
    return (await orderState(TOKEN, { ...charge, orderId: order.id, kind: 'card' })).refunded
  }
  it('soma os centavos sem arredondar cada devolução', async () => {
    expect(await read([refund, { ...refund, id: 'R2', amount: '0.01' }])).toBe(126)
  })
  it('mantém em conferência ID repetido ou mais de um pagamento', async () => {
    expect(await read([refund, refund])).toBeNull()
    expect(await read([refund], [{ id: 'P1' }, { id: 'P2' }])).toBeNull()
  })
  it.each([{ amount: '1.001' }, { amount: '0' }, { amount: '40.01' }, { amount: '55' }, { transaction_id: 'P2' }, { status: 'pending' }])(
    'recusa a soma inteira com dado inconsistente %j', async (change) => {
      expect(await read([refund, { ...refund, id: 'R2', ...change }])).toBeNull()
    })
})
