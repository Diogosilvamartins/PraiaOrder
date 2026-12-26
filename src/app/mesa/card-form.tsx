'use client'
import { useEffect, useRef, useState } from 'react'
import { Notice } from '@/components/ui'

export type TypedCard = { token: string; method: string; type: 'credit_card' | 'debit_card'; document?: { type: string; number: string } }

type Data = { token: string; payment_method_id: string; payer?: { identification?: { type?: string; number?: string } } }
type Brick = { unmount: () => void }
type MercadoPago = new (key: string, options: object) => { bricks: () => { create: (name: string, id: string, settings: object) => Promise<Brick> } }
declare global { interface Window { MercadoPago?: MercadoPago } }

const SDK = 'https://sdk.mercadopago.com/js/v2'
let loading: Promise<MercadoPago> | null = null

function sdk(): Promise<MercadoPago> {
  if (window.MercadoPago) return Promise.resolve(window.MercadoPago)
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = SDK
    script.onload = () => (window.MercadoPago ? resolve(window.MercadoPago) : reject(new Error('sdk')))
    script.onerror = () => { loading = null; script.remove(); reject(new Error('sdk')) }
    document.head.append(script)
  })
  return loading
}

/**
 * O formulário de cartão do próprio Mercado Pago, dentro da nossa tela e sem login. Os dados do cartão
 * ficam com ele; aqui chega só um código de uso único. `onPay` rejeita para o botão voltar a valer.
 */
export function CardForm({ publicKey, cents, onPay }: { publicKey: string; cents: number; onPay: (card: TypedCard) => Promise<void> }) {
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const pay = useRef(onPay)
  useEffect(() => { pay.current = onPay })

  useEffect(() => {
    let brick: Brick | undefined
    let gone = false
    void (async () => {
      try {
        const MercadoPago = await sdk()
        if (gone) return
        brick = await new MercadoPago(publicKey, { locale: 'pt-BR' }).bricks().create('cardPayment', 'card-brick', {
          // O Mercado Pago exige um e-mail: vai um endereço nosso, e o cliente não digita nada disso.
          initialization: { amount: cents / 100, payer: { email: `cliente@${window.location.hostname}` } },
          customization: { paymentMethods: { maxInstallments: 1 } },
          callbacks: {
            onReady: () => setState('ready'),
            onError: () => {},
            onSubmit: (data: Data, extra?: { paymentTypeId?: string }) => {
              const id = data.payer?.identification
              return pay.current({
                token: data.token, method: data.payment_method_id, type: extra?.paymentTypeId === 'debit_card' ? 'debit_card' : 'credit_card',
                document: id?.type && id.number ? { type: id.type, number: id.number.replace(/[^0-9A-Z]/gi, '').toUpperCase() } : undefined,
              })
            },
          },
        })
        if (gone) brick.unmount()
      } catch {
        if (!gone) setState('failed')
      }
    })()
    return () => { gone = true; brick?.unmount() }
  }, [publicKey, cents])

  return (
    <div>
      {state === 'loading' && <p role="status">Abrindo o formulário do cartão…</p>}
      {state === 'failed' && <Notice message="O formulário do cartão não abriu. Toque em Voltar e tente de novo." />}
      <div id="card-brick" />
    </div>
  )
}
