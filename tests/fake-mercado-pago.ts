import { createServer, type Server } from 'node:http'

export type FakeOrder = { id: string; external_reference: string; total_amount: string; status: string; status_detail: string; created_date?: string; authorization?: string; payer?: { email: string; identification?: unknown }; method?: unknown }

/** Falha de um envio ou de um cancelamento. Sem `status`, a conexão cai sem resposta; com `applied`, o pedido foi atendido antes da falha. */
export type Fault = { status?: number; code?: string; retryAfter?: number; applied?: boolean }

type Sent = { external_reference: string; total_amount: string; payer: { email: string }; transactions: { payments: { payment_method: { type: string } }[] } }

type Reply = [code: number, body: unknown, headers?: Record<string, string>] | 'drop'

const failure = ({ status, code = 'fault', retryAfter }: Fault): Reply => status === undefined ? 'drop'
  : [status, { errors: [{ code, message: code }] }, retryAfter === undefined ? {} : { 'Retry-After': String(retryAfter) }]
const error = (status: number, code: string) => failure({ status, code })
const DAY = 86_400_000

/** Imita só o que o app usa do Mercado Pago, na porta de MP_API_URL do ambiente de teste. */
export async function fakeMercadoPago() {
  const orders: FakeOrder[] = []
  const grants: Record<string, string>[] = []
  /** O que chegou em /v1/orders, para conferir com que chave o app chamou. */
  const requests: { method: string; url: string; authorization?: string; key?: string }[] = []
  /**
   * `card` é o que o Mercado Pago responde ao cartão; `lost` derruba a resposta depois de criar o pedido.
   * `send`, `cancel` e `search` são filas de falhas, uma por chamada. `delay` atrasa, em ms, tudo de /v1/orders.
   */
  const state = {
    failOrders: false, refuseOrders: false, card: 'paid' as 'paid' | 'review' | 'lost' | 'action_required',
    send: [] as Fault[], cancel: [] as Fault[], search: [] as Fault[], delay: 0, emptySearch: false,
    /** A busca devolve também ordens de outra referência, que o app tem de ignorar. */
    looseSearch: false,
  }
  const keys = new Map<string, FakeOrder>()
  const cancelKeys = new Set<string>()
  let barrier: { held: boolean; opened: Promise<void>; release: () => void } | undefined

  /** Barreira das corridas: segura a resposta do próximo envio até chegar outro. Chame a função devolvida se o outro pode não vir. */
  const hold = () => {
    let open!: () => void
    const opened = new Promise<void>((resolve) => { open = resolve })
    const release = () => {
      if (barrier?.opened === opened) barrier = undefined
      open()
    }
    barrier = { held: false, opened, release }
    return release
  }

  const create = (body: Sent, authorization: string | undefined, key: string): Reply => {
    if (state.failOrders) return [500, {}]
    const fault = state.send.shift()
    if (fault && !fault.applied) return failure(fault)
    if (state.refuseOrders) {
      return [402, {
        errors: [{ code: 'failed', message: `The following transactions failed for ${body.payer.email}`, details: ['PAY01ABC: high_risk'] }],
        data: { id: 'ORD01ABC', status: 'failed', payer: body.payer, transactions: { payments: [{ id: 'PAY01ABC', status_detail: 'high_risk' }] } },
      }]
    }
    // Mesma chave de idempotência, mesmo pedido: nunca uma segunda cobrança.
    const method = body.transactions.payments[0].payment_method
    const card = method.type !== 'bank_transfer'
    const order = keys.get(key) ?? {
      id: `ORD${Date.now()}${orders.length}`, external_reference: body.external_reference, total_amount: body.total_amount,
      status: 'action_required', status_detail: 'waiting_transfer', created_date: new Date().toISOString(), authorization, payer: body.payer, method,
    }
    if (!keys.has(key)) {
      keys.set(key, order)
      orders.push(order)
      if (card) {
        Object.assign(order, state.card === 'review' ? { status: 'processing', status_detail: 'in_process' }
          : state.card === 'action_required' ? { status: 'action_required', status_detail: 'waiting_capture' }
            : { status: 'processed', status_detail: 'accredited' })
      }
    }
    if (fault) return failure(fault)
    if (card && state.card === 'lost') return [500, {}]
    return [201, card ? order : { ...order, transactions: { payments: [{ payment_method: { id: 'pix', qr_code: `00020126PIX${order.id}` } }] } }]
  }

  /** O formato da resposta da busca ainda não foi conferido no ambiente de teste do Mercado Pago. */
  const search = (query: URLSearchParams): Reply => {
    const fault = state.search.shift()
    if (fault) return failure(fault)
    const begin = Date.parse(query.get('begin_date') ?? ''), end = Date.parse(query.get('end_date') ?? '')
    if (!(end >= begin && end - begin <= 30 * DAY)) return error(400, 'invalid_date_range')
    const data = state.emptySearch ? [] : orders.filter((o) => {
      const at = o.created_date ? Date.parse(o.created_date) : begin
      return (state.looseSearch || o.external_reference === query.get('external_reference')) && at >= begin && at <= end
    })
    return [200, { data, paging: { total: data.length, total_pages: 1, offset: 0, limit: 50 } }]
  }

  const cancel = (id: string, key: string | undefined): Reply => {
    if (!key) return error(400, 'empty_required_header')
    const fault = state.cancel.shift()
    if (fault && !fault.applied) return failure(fault)
    const order = orders.find((o) => o.id === id)
    if (!order) return error(404, 'order_not_found')
    if (keys.has(key) || cancelKeys.has(key)) return error(409, 'idempotency_key_already_used')
    if (order.status === 'canceled') return error(409, 'order_already_canceled')
    if (!['created', 'action_required'].includes(order.status)) return error(409, 'cannot_cancel_order')
    cancelKeys.add(key)
    Object.assign(order, { status: 'canceled', status_detail: 'canceled_transaction' })
    return fault ? failure(fault) : [200, order]
  }

  const server: Server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    const reply = (code: number, body: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(code, { 'Content-Type': 'application/json', ...headers })
      response.end(JSON.stringify(body))
    }
    if (request.url === '/oauth/token') {
      grants.push(JSON.parse(text))
      return reply(200, { access_token: `APP_USR-${grants.length}`, refresh_token: `TG-${grants.length}`, user_id: 123, public_key: 'APP_USR-publica', expires_in: 15_552_000, live_mode: true })
    }
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://127.0.0.1')
    const key = request.headers['x-idempotency-key'] as string | undefined
    const { authorization } = request.headers
    if (pathname.startsWith('/v1/orders')) requests.push({ method: request.method ?? '', url: request.url ?? '', authorization, key })

    let outcome: Reply
    let wait: Promise<void> | undefined
    const cancelled = /^\/v1\/orders\/([^/]+)\/cancel$/.exec(pathname)
    if (pathname === '/v1/orders' && request.method === 'POST') {
      if (barrier?.held) barrier.release()
      else if (barrier) { barrier.held = true; wait = barrier.opened }
      outcome = create(JSON.parse(text), authorization, String(key))
    } else if (cancelled && request.method === 'POST') outcome = cancel(cancelled[1], key)
    else if (pathname.endsWith('/refund') && request.method === 'POST') {
      const order = orders.find(o => pathname === '/v1/orders/' + o.id + '/refund')
      if (!order || !key || order.status !== 'processed' || text !== '{}') outcome = error(400, 'invalid_refund')
      else {
        Object.assign(order, { status: 'refunded', status_detail: 'refunded' })
        outcome = [201, order]
      }
    }
    else if (pathname === '/v1/orders' && request.method === 'GET') outcome = search(searchParams)
    else {
      const order = orders.find((o) => pathname === `/v1/orders/${o.id}`)
      outcome = order ? [200, order] : [404, {}]
    }
    await wait
    if (state.delay) await new Promise((resolve) => setTimeout(resolve, state.delay))
    if (outcome === 'drop') return void request.socket.destroy()
    reply(...outcome)
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(3999, '127.0.0.1', resolve) })

  const set = (order: FakeOrder, status: string, detail: string) => { order.status = status; order.status_detail = detail }
  return {
    orders, grants, requests, state, hold, set,
    pay: (order: FakeOrder) => set(order, 'processed', 'accredited'),
    refund: (order: FakeOrder, kind: 'total' | 'partial' = 'total') =>
      kind === 'partial' ? set(order, 'processed', 'partially_refunded') : set(order, 'refunded', 'refunded'),
    dispute: (order: FakeOrder, detail: 'in_process' | 'settled' | 'reimbursed' = 'in_process') => set(order, 'charged_back', detail),
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections() }),
  }
}
