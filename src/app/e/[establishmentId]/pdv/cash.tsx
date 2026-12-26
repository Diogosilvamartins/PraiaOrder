'use client'
import { useRouter } from 'next/navigation'
import { useRef, useState, useTransition, type FormEvent } from 'react'
import { Icon } from '@/components/icons'
import { Sheet } from '@/components/sheet'
import { Badge, Button, Field } from '@/components/ui'
import { CASH_INPUT, formatPrice, parseCash } from '@/features/money'
import type { CashOpen, CashResult, CashState } from '@/features/pdv/types'
import { send } from './send'

const ERRORS = {
  stale: 'Alguém abriu ou fechou o caixa antes. A tela já foi atualizada.',
  forbidden: 'Você não pode fazer isso.',
  bad: 'Valor maior que o dinheiro em caixa. Confira.',
}

/** Envia, fecha a gaveta em volta e atualiza a tela. */
function useCash(establishmentId: string) {
  const router = useRouter()
  const form = useRef<HTMLFormElement>(null)
  const [busy, start] = useTransition()
  const [error, setError] = useState('')
  const run = (body: object) => start(async () => {
    setError('')
    try {
      const answer = await send<CashResult | { error: string }>(establishmentId, body)
      router.refresh()
      if (!('result' in answer)) return setError('Confira os campos.')
      if (answer.result !== 'ok') return setError(ERRORS[answer.result])
      form.current?.closest('dialog')?.close()
    } catch {
      setError('Sem resposta. Toque de novo: não registra duas vezes.')
    }
  })
  return { form, busy, error, setError, run }
}

const Problem = ({ children }: { children: string }) => (children ? <p role="alert" className="font-semibold text-price">{children}</p> : null)

function OpenCash({ establishmentId }: { establishmentId: string }) {
  const { form, busy, error, setError, run } = useCash(establishmentId)
  const [opening, setOpening] = useState('0,00')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const cents = parseCash(opening)
    if (cents === null) return setError('Digite o valor como 100,00.')
    run({ kind: 'open', cents })
  }
  return (
    <form ref={form} onSubmit={submit} className="card flex flex-wrap items-end gap-4 border-2 border-warn!">
      <div className="min-w-60 flex-1">
        <p className="flex items-center gap-2 text-xl font-bold"><Icon name="lock" className="size-6 text-warn" />Caixa Fechado</p>
        <p className="text-muted">Abra o caixa para começar a vender. Com ele fechado, você só lança em comanda.</p>
      </div>
      <div className="w-44"><Field label="Troco inicial" {...CASH_INPUT} required value={opening} onChange={(e) => setOpening(e.target.value)} onFocus={(e) => e.target.select()} /></div>
      <Button variant="good" className="w-auto!" disabled={busy}>{busy ? 'Abrindo…' : 'Abrir Caixa'}</Button>
      <Problem>{error}</Problem>
    </form>
  )
}

function Move({ establishmentId, id, kind }: { establishmentId: string; id: string; kind: 'withdrawal' | 'deposit' }) {
  const { form, busy, error, setError, run } = useCash(establishmentId)
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  // A mesma chave enquanto o conteúdo não muda: repetir sem resposta não registra duas vezes.
  const attempt = useRef({ what: '', key: '' })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const cents = parseCash(amount)
    if (!cents) return setError('Digite um valor maior que zero, como 50,00.')
    const what = `${cents}:${note}`
    if (attempt.current.what !== what) attempt.current = { what, key: crypto.randomUUID() }
    run({ kind: 'move', id, move: kind, cents, note, key: attempt.current.key })
  }
  return (
    <form ref={form} onSubmit={submit} className="card space-y-3">
      <p className="text-muted">{kind === 'withdrawal' ? 'Dinheiro que sai da gaveta, como pagar o gelo ou levar ao cofre.' : 'Dinheiro que entra na gaveta sem ser venda, como mais troco.'}</p>
      <Field label="Valor" placeholder="50,00" {...CASH_INPUT} required value={amount} onChange={(e) => setAmount(e.target.value)} />
      <Field label="Descrição (opcional)" maxLength={100} value={note} onChange={(e) => setNote(e.target.value)} />
      <Problem>{error}</Problem>
      <Button disabled={busy}>{busy ? 'Registrando…' : kind === 'withdrawal' ? 'Registrar sangria' : 'Registrar suprimento'}</Button>
    </form>
  )
}

function CloseCash({ establishmentId, cash }: { establishmentId: string; cash: CashOpen }) {
  const { form, busy, error, setError, run } = useCash(establishmentId)
  const [counted, setCounted] = useState('')
  const [note, setNote] = useState('')
  const cents = parseCash(counted)
  const gap = cents === null ? null : cents - cash.expected
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (cents === null) return setError('Digite quanto dinheiro há na gaveta, como 350,00.')
    run({ kind: 'close', id: cash.id, counted: cents, note })
  }
  return (
    <form ref={form} onSubmit={submit} className="space-y-5">
      <dl className="card space-y-2">
        <Line name="Abertura" cents={cash.opening} />
        <Line name="Vendas em dinheiro" cents={cash.cash} />
        <Line name="Suprimentos" cents={cash.deposits} />
        <Line name="Sangrias" cents={-cash.withdrawals} />
        <Line name="Esperado na gaveta" cents={cash.expected} strong />
      </dl>
      <div className="card space-y-3">
        <Field label="Valor Contado" placeholder="350,00" {...CASH_INPUT} required value={counted} onChange={(e) => setCounted(e.target.value)} />
        {gap !== null && (
          <p role="status" className={`rounded-control p-3 font-bold ${gap === 0 ? 'bg-good-soft text-good' : 'bg-warn-soft text-warn'}`}>
            {gap === 0 ? 'Bateu certinho.' : `Diferença: ${gap > 0 ? 'sobram' : 'faltam'} ${formatPrice(Math.abs(gap))}`}
          </p>
        )}
        <Field label="Observações (opcional)" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
        <Problem>{error}</Problem>
        <Button variant="bill" disabled={busy}>{busy ? 'Fechando…' : 'Fechar Caixa'}</Button>
      </div>
    </form>
  )
}

const Line = ({ name, cents, strong }: { name: string; cents: number; strong?: boolean }) => (
  <div className={`flex justify-between gap-3 ${strong ? 'border-t border-line pt-2 text-xl font-bold' : ''}`}><dt>{name}</dt><dd className="font-semibold">{formatPrice(cents)}</dd></div>
)

export function Cash({ establishmentId, cash }: { establishmentId: string; cash: CashState }) {
  const c = cash.open
  const history = cash.closed.length > 0 && (
    <Sheet trigger="Caixas anteriores" title="Caixas anteriores">
      {cash.closed.map((x) => (
        <dl key={x.id} className="card space-y-2">
          <p className="font-bold">{x.opened} a {x.closed}{x.by ? `, fechado por ${x.by}` : ''}</p>
          <Line name="Esperado" cents={x.expected} />
          <Line name="Contado" cents={x.counted} />
          <Line name="Diferença" cents={x.counted - x.expected} strong />
          {x.note && <p className="text-muted">{x.note}</p>}
        </dl>
      ))}
    </Sheet>
  )
  if (!c) return <div className="space-y-3"><OpenCash establishmentId={establishmentId} />{history}</div>

  return (
    <section aria-label="Caixa" className="card space-y-1 pb-2!">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <p><Badge tone="good">Caixa aberto</Badge><span className="mt-1 block text-base text-muted">Desde {c.opened}{c.by ? `, por ${c.by}` : ''}</span></p>
        <p><span className="block text-base text-muted">Vendas</span><strong className="text-2xl">{formatPrice(c.cash + c.pix + c.credit + c.debit + c.card)}</strong></p>
        <p><span className="block text-base text-muted">Esperado em Caixa</span><strong className="text-2xl">{formatPrice(c.expected)}</strong></p>
        <div className="flex flex-wrap gap-2 lg:ml-auto">
          <Sheet trigger="Sangria" title="Sangria"><Move establishmentId={establishmentId} id={c.id} kind="withdrawal" /></Sheet>
          <Sheet trigger="Suprimento" title="Suprimento"><Move establishmentId={establishmentId} id={c.id} kind="deposit" /></Sheet>
          <Sheet trigger="Fechar Caixa" title="Fechar Caixa" variant="bill"><CloseCash establishmentId={establishmentId} cash={c} /></Sheet>
        </div>
      </div>
      <details>
        <summary className="flex min-h-12 items-center font-bold text-brand">Ver por forma de pagamento e movimentações</summary>
        <div className="grid gap-5 md:grid-cols-2">
          <dl className="space-y-2">
            <Line name="Dinheiro" cents={c.cash} />
            <Line name="Pix" cents={c.pix} />
            <Line name="Crédito" cents={c.credit} />
            <Line name="Débito" cents={c.debit} />
            {c.card > 0 && <Line name="Cartão, recebido na comanda" cents={c.card} />}
          </dl>
          <div className="space-y-2">
            {c.movements.length === 0 ? <p className="text-muted">Nenhuma sangria ou suprimento.</p> : (
              <ul className="divide-y divide-line">
                {c.movements.map((m) => (
                  <li key={m.id} className="flex justify-between gap-3 py-2">
                    <span>{m.kind === 'withdrawal' ? 'Sangria' : 'Suprimento'}, {m.time}{m.by ? `, ${m.by}` : ''}{m.note && <span className="block text-base text-muted">{m.note}</span>}</span>
                    <strong className={m.kind === 'withdrawal' ? 'text-price' : 'text-good'}>{m.kind === 'withdrawal' ? '−' : '+'} {formatPrice(m.cents)}</strong>
                  </li>
                ))}
              </ul>
            )}
            {history}
          </div>
        </div>
      </details>
    </section>
  )
}
