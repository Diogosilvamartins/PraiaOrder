import { afterEach, describe, expect, it, vi } from 'vitest'
import { refundBody, sendRefund } from '@/features/online-payment/mercado-pago'

vi.mock('@/env', () => ({ env: () => ({ MP_API_URL: 'http://127.0.0.1' }) }))
afterEach(() => vi.unstubAllGlobals())
const charge = { id: 'local', orderId: 'ORD', cents: 2, kind: 'pix' as const, previous: 0, amount: 2 }
const payment = { id: 'PAY', status: 'processed', amount: '0.02' }
const order = { id: 'ORD', status: 'processed', status_detail: 'accredited', total_amount: '0.02',
  external_reference: 'local', transactions: { payments: [payment] } }

describe('devolução pela API Orders', () => {
  it('Pix integral usa corpo vazio e o parcial identifica transação e centavos', () => {
    expect(refundBody(order, charge)).toEqual({})
    expect(refundBody(order, { ...charge, amount: 1 })).toEqual({ transactions: [{ id: 'PAY', amount: '0.01' }] })
  })
  it('só devolve o restante quando o parcial anterior confere', () => {
    const partial = { ...order, status_detail: 'partially_refunded', transactions: {
      payments: [payment], refunds: [{ id: 'REF', transaction_id: 'PAY', status: 'processed', amount: '0.01' }],
    } }
    expect(refundBody(partial, charge)).toBeNull()
    expect(refundBody(partial, { ...charge, previous: 1 })).toBeNull()
    expect(refundBody(partial, { ...charge, previous: 1, amount: 1 })).toEqual({ transactions: [{ id: 'PAY', amount: '0.01' }] })
  })
  it.each([{ id: 'outra' }, { external_reference: 'outra' }, { total_amount: '0.03' },
    { status: 'charged_back' }, { transactions: { payments: [payment, payment] } },
    { transactions: { payments: [payment], refunds: [{ status: 'processing' }] } }])('bloqueia divergência %j', change => {
    expect(refundBody({ ...order, ...change }, charge)).toBeNull()
  })
  it('resposta perdida mantém a chave e não repete o POST', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(order)).mockRejectedValueOnce(new Error())
    vi.stubGlobal('fetch', fetch)
    expect(await sendRefund('teste', charge, 'chave')).toBe('check')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls[1]).toMatchObject(['http://127.0.0.1/v1/orders/ORD/refund', {
      method: 'POST', headers: { 'X-Idempotency-Key': 'chave' }, body: '{}',
    }])
  })
})
