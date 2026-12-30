'use client'
import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { Pay } from '@/app/mesa/pay'
import { Button, Notice } from '@/components/ui'
import { formatPrice } from '@/features/money'
import type { Checkout } from '@/features/pdv/checkout'
import { Paper } from '../../print'

export function CounterCheckout({ method: initial, view, enabled, establishment, url }: {
  method?: string; view: Checkout; enabled: boolean; establishment: string; url: string
}) {
  const router = useRouter()
  const { paid, cents, subtotal, lines, attempt } = view
  useEffect(() => {
    if (!attempt || paid) return
    const refresh = () => { if (!document.hidden) router.refresh() }
    const timer = setInterval(refresh, 4000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [router, attempt, paid])

  const cardType = initial === 'debito' ? 'debit_card' : initial === 'credito' ? 'credit_card' : undefined
  const openCard = !!cardType || initial === 'cartao'
  const method = paid === 'pix' ? 'Pix' : 'Cartão'
  return (
    <>
      <section className="card space-y-3 print:hidden">
        {lines.map((line, index) => (
          <div key={index} className="flex justify-between gap-3">
            <span>{line.quantity} × {line.name}<span className="block text-muted">{line.details}</span></span>
            <span>{formatPrice(line.cents)}</span>
          </div>
        ))}
        {cents > subtotal && <p className="flex justify-between">Serviço <span>{formatPrice(cents - subtotal)}</span></p>}
        <p className="flex justify-between border-t border-line pt-3 text-2xl font-bold">Total <span>{formatPrice(cents)}</span></p>
      </section>
      <section className="card relative space-y-3 print:hidden">
        {paid ? (
          <>
            <Notice good message={`Pagamento confirmado · ${method} · ${formatPrice(cents)}`} />
            <Button type="button" onClick={() => window.print()}>Imprimir recibo</Button>
          </>
        ) : view.blocked || !enabled ? (
          <Notice message="Checkout indisponível. Confira o caixa, a comanda e os pagamentos antes de receber novamente." />
        ) : (
          <>
            {initial === 'conferir' && !attempt && !view.ended && <Notice message="O pedido já foi registrado. Confira o pagamento antes de tentar novamente." />}
            {openCard && !view.publicKey && <Notice message="Cartão online indisponível nesta conta. Use Pix ou chame o responsável." />}
            <p className="text-base text-muted">Pague aqui sem precisar de conta no Mercado Pago.</p>
            <Pay startWithCard={openCard} cardType={cardType} due={cents} payment={view} charge={view.charge} pix publicKey={view.publicKey}
              url={url} split={false} help="chame o responsável pelo caixa" />
          </>
        )}
      </section>
      {paid && <Paper kind="receipt" establishment={establishment} sold={{
        lines, subtotal, service: cents - subtotal, total: cents, received: null, method,
        number: view.number, note: view.note, place: view.place,
        time: new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Bahia' }).format(new Date(view.created)),
      }} />}
    </>
  )
}
