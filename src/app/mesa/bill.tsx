'use client'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { Button, Notice } from '@/components/ui'
import type { CustomerTab } from '@/features/customer/session'
import { formatPrice } from '@/features/money'
import { billsFor } from '@/features/pdv/math'
import { Pay } from './pay'

/** A conta do local, somando os pedidos de todos que estão nele. Com mais gente, a parte desta pessoa vem primeiro. */
export function Bill({ tab }: { tab: CustomerTab }) {
  const router = useRouter()
  const [state, setState] = useState<'idle' | 'sending' | 'failed'>('idle')
  const [cash, setCash] = useState(false)
  const due = Math.max(0, tab.total - tab.paid)
  const mine = tab.people > 1 ? tab.mine : null
  const amount = mine?.due || due

  const ask = async (cashFor: number | null, card = false) => {
    setState('sending')
    navigator.vibrate?.(30)
    try {
      const response = await fetch('/mesa/conta', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cashFor, card }), signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) throw new Error(`http ${response.status}`)
      router.refresh()
      setCash(false)
      setState('idle')
    } catch {
      setState('failed')
    }
  }

  const line = (label: string, cents: number) => <div className="flex justify-between gap-3"><dt>{label}</dt><dd>{formatPrice(cents)}</dd></div>
  return (
    <section aria-labelledby="bill" className="card space-y-4">
      <h2 id="bill" className="text-2xl font-bold">{mine ? 'Conta da mesa' : 'Sua conta'}</h2>
      {mine && (
        <section aria-label="Sua parte" className="space-y-2 rounded-control bg-brand-soft p-4">
          <h3 className="text-xl font-bold">Sua parte</h3>
          <ul className="space-y-1">
            {tab.items.map((item, i) => (
              <li key={i} className="flex justify-between gap-3">
                <span>{item.quantity}x {item.name}{item.cents !== item.whole && <span className="block text-base text-muted">Dividido, de {formatPrice(item.whole)}</span>}</span>
                <span>{formatPrice(item.cents)}</span>
              </li>
            ))}
          </ul>
          <dl className="space-y-1 border-t border-line pt-2">
            {mine.service > 0 && line('Taxa de serviço (opcional)', mine.service)}
            {mine.paid > 0 && line('Você já pagou', mine.paid)}
            <div className="flex justify-between gap-3 text-xl font-bold"><dt>{mine.due > 0 ? 'Você paga' : 'Sua parte está paga'}</dt><dd>{mine.due > 0 && formatPrice(mine.due)}</dd></div>
          </dl>
          <p className="text-base text-muted">Para dividir um item com alguém, peça ao garçom.</p>
        </section>
      )}
      <dl aria-label="Total" className="space-y-1">
        {line(mine ? 'Pedidos de todos' : 'Pedidos', tab.subtotal)}
        {tab.service > 0 && line('Taxa de serviço (opcional)', tab.service)}
        {tab.paid > 0 && line('Já pago', tab.paid)}
        <div className="flex justify-between gap-3 text-2xl font-bold"><dt>Falta</dt><dd>{formatPrice(due)}</dd></div>
      </dl>
      {!tab.selfPay ? due > 0 && (
        <div className="space-y-2">
          <Button type="button" disabled={tab.billRequested || state === 'sending'} onClick={() => void ask(null)}>
            {tab.billRequested ? 'Conta pedida' : state === 'sending' ? 'Pedindo…' : 'Pedir a conta'}
          </Button>
          <p className="text-base text-muted">O garçom vem até você para o pagamento.</p>
        </div>
      ) : (
        <>
          {due > 0 && !cash && <Pay due={due} mine={mine?.due} charge={tab.charge} pix={tab.pix} publicKey={tab.pix ? tab.publicKey : null} onMachine={() => void ask(null, true)} />}
          {tab.wantsCard && due > 0 && <p role="status" className="rounded-control bg-good-soft p-4 font-bold text-good">Espere o garçom com a maquininha.</p>}
          {tab.cashFor !== null && !cash ? (
            <div className="space-y-2 rounded-control bg-good-soft p-4">
              <p role="status" className="font-bold text-good">Espere o garçom para pagar em dinheiro{tab.cashFor > 0 ? `, com troco para ${formatPrice(tab.cashFor)}` : ', sem troco'}.</p>
              <button type="button" className="min-h-12 font-bold text-brand underline" onClick={() => setCash(true)}>Mudar o troco</button>
            </div>
          ) : cash ? (
            <div role="group" aria-label="Troco" className="space-y-2">
              <p className="font-semibold">Pagar {formatPrice(amount)} em dinheiro. Precisa de troco?</p>
              <div className="grid grid-cols-2 gap-2">
                <Button type="button" className="px-2!" disabled={state === 'sending'} onClick={() => void ask(0)}>Sem troco</Button>
                {billsFor(amount).slice(1).map((note) => (
                  <Button key={note} type="button" variant="secondary" className="px-2!" disabled={state === 'sending'} onClick={() => void ask(note)}>Para {formatPrice(note)}</Button>
                ))}
              </div>
              <button type="button" className="min-h-12 font-bold text-brand underline" onClick={() => setCash(false)}>Voltar</button>
            </div>
          ) : due > 0 && (
            <Button type="button" variant="secondary" disabled={state === 'sending'} onClick={() => setCash(true)}>Dinheiro</Button>
          )}
        </>
      )}
      {state === 'failed' && <Notice message="Não deu para pedir. Toque de novo." />}
    </section>
  )
}
