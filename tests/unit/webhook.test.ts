/** Autenticidade do aviso do Mercado Pago (CT-02 da SPEC pagamentos-duplicados-mercado-pago). */
import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { countRejected, signatureRejection } from '@/features/online-payment/webhook'

const SECRET = 'segredo-do-webhook-de-teste'
const hmac = (text: string, secret = SECRET) => createHmac('sha256', secret).update(text).digest('hex')
const signed = (ts: string, text = `id:ORD1;request-id:req-1;ts:${ts};`) => `ts=${ts},v1=${hmac(text)}`
const given = { signature: signed('1704908010'), requestId: 'req-1', dataId: 'ORD1' }
const valid = (over: Partial<Parameters<typeof signatureRejection>[0]> = {}, secret = SECRET) => signatureRejection({ ...given, ...over }, secret) === null

describe('assinatura do aviso', () => {
  it.each([['segundos', '1704908010'], ['milissegundos', '1742505638683']])('vale com ts em %s, sem conferir a idade', (_, ts) => {
    expect(valid({ signature: signed(ts) })).toBe(true)
  })

  it('aceita espaços, outra ordem e versões que não conhece', () => {
    const [ts, v1] = given.signature.split(',')
    expect(valid({ signature: ` ${v1} , v2=abc, ${ts} ` })).toBe(true)
  })

  it('par ausente é omitido do texto assinado', () => {
    expect(valid({ dataId: null, signature: signed('1', 'request-id:req-1;ts:1;') })).toBe(true)
    expect(valid({ requestId: null, signature: signed('1', 'id:ORD1;ts:1;') })).toBe(true)
    expect(valid({ dataId: '', requestId: ' ', signature: signed('1', 'ts:1;') })).toBe(true)
  })

  it.each([
    ['ausente', null], ['vazia', ''], ['sem ts', `v1=${hmac('id:ORD1;request-id:req-1;')}`], ['sem v1', 'ts=1704908010'],
    ['com ts que não é número', signed('agora')], ['curta', 'ts=1704908010,v1=abc'],
    ['que não é hexadecimal', `ts=1704908010,v1=${'z'.repeat(64)}`], ['errada', `ts=1704908010,v1=${'0'.repeat(64)}`],
  ])('recusa assinatura %s', (_, signature) => {
    expect(valid({ signature })).toBe(false)
  })

  it('recusa o que foi alterado e outro segredo', () => {
    expect(valid({ dataId: 'ORD2' })).toBe(false)
    expect(valid({ requestId: 'req-2' })).toBe(false)
    expect(valid({ signature: given.signature.replace('ts=1704908010', 'ts=1704908011') })).toBe(false)
    expect(valid({}, 'outro-segredo-qualquer')).toBe(false)
    expect(valid({}, '')).toBe(false)
  })
})

describe('diagnóstico de assinatura recusada', () => {
  it('distingue configuração, cabeçalho e formato sem expor valores', () => {
    expect(signatureRejection(given, '')).toBe('missing_secret')
    expect(signatureRejection({ ...given, signature: null }, SECRET)).toBe('missing_signature')
    expect(signatureRejection({ ...given, signature: signed('x') }, SECRET)).toBe('invalid_ts')
    expect(signatureRejection({ ...given, signature: 'ts=1,v1=x' }, SECRET)).toBe('invalid_v1')
    expect(signatureRejection(given, SECRET)).toBeNull()
  })

  it('informa quais campos faltaram somente se a assinatura divergir', () => {
    expect(signatureRejection(given, 'outro')).toBe('mismatch')
    expect(signatureRejection({ ...given, dataId: null }, SECRET)).toBe('mismatch_no_data_id')
    expect(signatureRejection({ ...given, requestId: null }, SECRET)).toBe('mismatch_no_request_id')
    expect(signatureRejection({ ...given, dataId: '', requestId: null }, SECRET)).toBe('mismatch_no_ids')
  })
})

vi.mock('@/db/client', () => ({ getDb: () => ({ execute: async () => [{ r: true }] }) }))

it('agrupa motivos, limita o log a uma linha por minuto e reinicia os totais', async () => {
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const flush = countRejected('missing_signature', 0)
    expect(countRejected('invalid_ts', 0)).toBeNull()
    await flush!()
    await countRejected('mismatch', 0)!()
    expect(log).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 61_000)
    await countRejected('mismatch', 0)!()
    expect(log.mock.calls).toEqual([
      ['Aviso do Mercado Pago recusado', 401, 2, { missing_signature: 1, invalid_ts: 1 }],
      ['Aviso do Mercado Pago recusado', 401, 2, { mismatch: 2 }],
    ])
  } finally {
    vi.useRealTimers()
    log.mockRestore()
  }
})
