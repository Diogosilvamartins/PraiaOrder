import { createServer, type Server } from 'node:http'

export type FakeOrder = { id: string; external_reference: string; total_amount: string; status: string; status_detail: string; authorization?: string; payer?: { email: string }; config?: { payment_method: unknown } }

/** Imita só o que o app usa do Mercado Pago, na porta de MP_API_URL do ambiente de teste. */
export async function fakeMercadoPago() {
  const orders: FakeOrder[] = []
  const grants: Record<string, string>[] = []
  const state = { failOrders: false, refuseOrders: false, checkoutHost: 'www.mercadopago.com.br' }
  const server: Server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    const reply = (code: number, body: unknown) => { response.writeHead(code, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)) }
    if (request.url === '/oauth/token') {
      grants.push(JSON.parse(text))
      return reply(200, { access_token: `APP_USR-${grants.length}`, refresh_token: `TG-${grants.length}`, user_id: 123, expires_in: 15_552_000, live_mode: true })
    }
    if (request.url === '/v1/orders' && request.method === 'POST') {
      if (state.failOrders) return reply(500, {})
      const body = JSON.parse(text)
      if (state.refuseOrders) {
        return reply(402, {
          errors: [{ code: 'failed', message: `The following transactions failed for ${body.payer.email}`, details: ['PAY01ABC: high_risk'] }],
          data: { id: 'ORD01ABC', status: 'failed', payer: body.payer, transactions: { payments: [{ id: 'PAY01ABC', status_detail: 'high_risk' }] } },
        })
      }
      const order = {
        id: `ORD${Date.now()}${orders.length}`, external_reference: body.external_reference, total_amount: body.total_amount,
        status: 'action_required', status_detail: 'waiting_transfer', authorization: request.headers.authorization, payer: body.payer,
      }
      orders.push(order)
      if (body.processing_mode === 'manual') {
        Object.assign(order, { status: 'created', status_detail: 'created', config: body.config })
        return reply(201, { ...order, checkout_url: `https://${state.checkoutHost}/checkout/v1/redirect?order_id=${order.id}` })
      }
      return reply(201, { ...order, transactions: { payments: [{ payment_method: { id: 'pix', qr_code: `00020126PIX${order.id}` } }] } })
    }
    const order = orders.find((o) => request.url === `/v1/orders/${o.id}`)
    return order ? reply(200, order) : reply(404, {})
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(3999, '127.0.0.1', resolve) })
  return {
    orders, grants, state,
    pay: (order: FakeOrder) => { order.status = 'processed'; order.status_detail = 'accredited' },
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections() }),
  }
}
