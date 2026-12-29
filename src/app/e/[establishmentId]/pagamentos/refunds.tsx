'use client'
import { useState } from 'react'
import { Badge, Button, Field, TextArea } from '@/components/ui'
import { CASH_INPUT, formatPrice, inputPrice, parseCash } from '@/features/money'
import type { RefundPanel } from '@/features/online-payment/refunds'
import { useMoney } from './use-money'

const labels = {
  pending: 'Aguardando o dono', sending: 'A confirmar', failed: 'Envio recusado ou não realizado',
  confirmed: 'Estorno conciliado', changed: 'Saldo alterado • confira o extrato', rejected: 'Recusado pelo dono',
}
const when = (at: string) => new Date(at).toLocaleString('pt-BR', { timeZone: 'America/Bahia' })
const method = (kind: string) => kind === 'pix' ? 'Pix' : 'Cartão'
const note = { name: 'reason', required: true, minLength: 10, maxLength: 500, placeholder: 'De 10 a 500 caracteres, sem dados pessoais' }

export function Refunds({ panel, est, owner }: { panel: RefundPanel; est: string; owner: boolean }) {
  const { busy, send } = useMoney(est)
  const [message, setMessage] = useState('')
  const [selected, setSelected] = useState('')
  const [search, setSearch] = useState('')
  const [value, setValue] = useState('')
  const pending = panel.history.filter(r => r.state === 'pending' || r.state === 'sending')
  const charges = panel.charges.filter(c => [method(c.kind), c.code, inputPrice(c.total), when(c.at)]
    .some(s => s.toLowerCase().includes(search.trim().toLowerCase())))
  async function act(data: Record<string, unknown>, success: string) {
    setMessage('Aguarde…')
    const response = await send(data)
    switch (response?.result) {
      case 'ok': setSelected(''); setMessage(success); break
      case 'bad': setMessage('Confira o valor e o motivo. Não informe cartão ou documento.'); break
      case 'forbidden': setMessage('Acesso negado.'); break
      case 'refund_failed': setMessage('Envio recusado ou não realizado. Confira a conta e o extrato do Mercado Pago.'); break
      case 'stale': setMessage('A situação mudou. Confira o histórico.'); break
      default: setMessage('Sem confirmação. Confira o histórico e consulte o status antes de qualquer outra devolução.')
    }
  }
  function entry(r: RefundPanel['history'][number]) {
    return <li key={r.id} className="space-y-2 border-t border-field py-3">
      <Badge tone={r.state === 'confirmed' ? 'good' : 'neutral'}>{labels[r.state]}</Badge>
      <p><strong>{formatPrice(r.cents)}</strong> de {formatPrice(r.total)} · {method(r.kind)} final {r.code} · {when(r.sold)}</p>
      <p className="break-words">Solicitado por {r.requester ?? 'usuário removido'} em {when(r.at)} — {r.reason}</p>
      {r.decided && <p className="break-words">Decisão de {r.reviewer ?? 'usuário removido'} em {when(r.decided)} — {r.decision}</p>}
      {r.finished && <p>Encerrado em {when(r.finished)}</p>}
      {owner && r.state === 'pending' && <form className="space-y-3" onSubmit={event => {
        event.preventDefault()
        const choice = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value')
        if (!choice || busy) return
        const reason = new FormData(event.currentTarget).get('reason')
        if (choice === 'approve' && !window.confirm('Devolver ' + formatPrice(r.cents) + ' pelo Mercado Pago na ordem final ' + r.code + '? Esta ação movimenta dinheiro e não pode ser desfeita.')) return
        void act({ kind: 'review-refund', id: r.id, choice, reason }, choice === 'approve' ? 'Estorno conciliado.' : 'Solicitação recusada.')
      }}>
        <p>Saldo antes da devolução <strong>{formatPrice(r.total - r.previous)}</strong>. A devolução pode reabrir saldo na comanda.</p>
        <TextArea label="Motivo da decisão" {...note} />
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} variant="secondary" type="submit" value="reject">Recusar</Button>
          <Button disabled={busy} variant="danger" type="submit" value="approve">Aprovar e devolver {formatPrice(r.cents)}</Button>
        </div>
      </form>}
      {r.state === 'sending' && <p>Não devolva de novo. Confira o extrato do Mercado Pago.</p>}
      {owner && r.state === 'sending' && <Button disabled={busy} type="button" variant="secondary"
        onClick={() => act({ kind: 'review-refund', id: r.id, choice: 'check', reason: '' }, 'Estorno conciliado.')}>Consultar status</Button>}
    </li>
  }
  return <section className="card my-5 space-y-3" aria-label="Estornos pelo Mercado Pago">
    <h2 className="text-2xl font-bold">Estornos pelo Mercado Pago</h2>
    <p>Somente o dono pode aprovar e devolver o dinheiro. O pedido continua registrado.</p>
    {message && <p role="status" className="font-bold">{message}</p>}
    {pending.length > 0 && <ul>{pending.map(entry)}</ul>}
    <details>
      <summary className="cursor-pointer py-2 font-bold">Solicitar estorno</summary>
      <Field label="Buscar nas últimas 100 cobranças elegíveis" placeholder="Valor, data, meio ou final da ordem" value={search}
        onChange={event => setSearch(event.target.value)} />
      {!charges.length && <p className="py-3">Nenhuma cobrança disponível para esta busca.</p>}
      {charges.map(c => {
        const balance = c.total - c.previous
        return <div key={c.id} className="space-y-2 border-b border-field py-3">
          <p><strong>{method(c.kind)} · {formatPrice(c.total)}</strong> · {when(c.at)} · final {c.code}</p>
          <p>Disponível para estorno <strong>{formatPrice(balance)}</strong></p>
          {selected !== c.id ? <Button variant="secondary" type="button" disabled={busy} onClick={() => {
            setSelected(c.id); setValue(inputPrice(balance)); setMessage('')
          }}>Selecionar cobrança</Button> : <form className="space-y-3" onSubmit={event => {
            event.preventDefault()
            const cents = parseCash(value)
            if (!cents || cents > balance) return setMessage('Informe um valor positivo até o saldo disponível.')
            const reason = new FormData(event.currentTarget).get('reason')
            void act({ kind: 'ask-refund', id: c.id, previous: c.previous, cents, reason }, 'Solicitação registrada para aprovação do dono.')
          }}>
            <Field label="Valor total ou parcial (R$)" required {...CASH_INPUT} value={value} onChange={event => setValue(event.target.value)} />
            <TextArea label="Motivo do estorno" {...note} />
            <Button disabled={busy} type="submit">Enviar solicitação</Button>
          </form>}
        </div>
      })}
    </details>
    <details><summary className="cursor-pointer py-2 font-bold">Histórico de estornos</summary>
      <ul>{panel.history.filter(r => !pending.includes(r)).map(entry)}</ul>
    </details>
  </section>
}
