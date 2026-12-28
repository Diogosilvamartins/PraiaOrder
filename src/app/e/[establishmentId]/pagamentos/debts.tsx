'use client'
import { useEffect, useRef, useState } from 'react'
import { Badge, Button, Field, Notice, Select } from '@/components/ui'
import { CASH_INPUT, formatPrice, parseCash } from '@/features/money'
import type { DebtRecord } from '@/features/online-payment/resolve'
import { age, Confirm, NO_ANSWER, WARNING } from './cases'
import { useMoney } from './use-money'

const BAD = 'Confira o valor e a data, e escreva de 10 a 500 caracteres em cada texto, sem número de cartão ou documento.'

/** O que as listas de pendência e de excedente têm em comum: a confirmação aberta, o envio e o resultado. */
export function useDecision<T>(establishmentId: string) {
  const { send, sending, busy } = useMoney(establishmentId)
  const [picked, setPicked] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<{ message: string; good?: boolean }>({ message: '' })
  const top = useRef<HTMLDivElement>(null)
  // O registro pode mudar de lista: o resultado fica no topo, à vista.
  useEffect(() => { if (notice.message) top.current!.scrollIntoView({ block: 'nearest' }) }, [notice])
  // Repetir o mesmo envio usa a mesma chave, e o banco não lança 2 vezes.
  const attempt = useRef({ what: '', key: '' })

  const pick = (next: T) => {
    setError('')
    setNotice({ message: '' })
    attempt.current = { what: '', key: '' }
    setPicked(next)
  }
  const keyFor = (what: unknown) => {
    const text = JSON.stringify(what)
    if (attempt.current.what !== text) attempt.current = { what: text, key: crypto.randomUUID() }
    return attempt.current.key
  }
  const confirm = async (body: Record<string, unknown>, done: string) => {
    setError('')
    const answer = await send(body)
    // O que a pessoa digitou continua na tela quando dá para tentar de novo.
    if (!answer) return setError(NO_ANSWER)
    if (answer.result === 'bad') return setError(BAD)
    // Anular recebimento ou devolução tem limite de dia e caixa para o gerente.
    if (answer.result === 'forbidden') return setError('Você não pode fazer isso agora. Chame o dono.')
    setNotice(answer.result === 'ok' ? { message: done, good: true } : { message: 'Os valores mudaram antes da sua ação. Confira a lista.' })
    setPicked(null)
  }
  return {
    picked, pick, close: () => setPicked(null), keyFor, confirm, error, setError, sending, busy,
    notice: <div ref={top} className="scroll-mt-24"><Notice {...notice} /></div>,
  }
}

/** Os valores do registro como estão e como ficam. `after` nulo: ainda falta escolher ou digitar. */
export function Changes({ rows }: { rows: [label: string, now: number, after: number | null][] }) {
  return (
    <table className="w-full text-base">
      <thead><tr className="text-muted"><td /><th scope="col" className="text-right">Agora</th><th scope="col" className="text-right">Depois</th></tr></thead>
      <tbody>
        {rows.map(([label, now, after]) => (
          <tr key={label} className="border-t border-line">
            <th scope="row" className="py-1 text-left font-semibold">{label}</th>
            <td className="py-1 text-right">{formatPrice(now)}</td>
            <td className="py-1 text-right font-bold">{after === null ? '—' : formatPrice(after)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export function History({ lines }: { lines: { at: string; text: string }[] }) {
  return (
    <details>
      <summary className="flex min-h-12 cursor-pointer items-center font-bold text-brand">Ver histórico</summary>
      <ol className="space-y-1 border-t border-line pt-2 text-base">
        {lines.map((line, i) => <li key={i}><span className="text-muted">{line.at}</span> {line.text}</li>)}
      </ol>
    </details>
  )
}

/** O valor digitado em centavos, se couber em `max`. */
export const typed = (text: string, max: number) => {
  const cents = parseCash(text)
  return cents && cents <= max ? cents : null
}

type Classification = 'prejuizo' | 'cortesia'
const NAMES: Record<Classification, string> = { prejuizo: 'Prejuízo', cortesia: 'Cortesia' }
const MEANING: Record<Classification, string> = {
  prejuizo: 'valor que o cliente deixou de pagar.',
  cortesia: 'a casa decidiu não cobrar.',
}
const MOVES: Record<string, string> = {
  released: 'Mesa liberada com pendência', reverted: 'Decisão revertida', refunded: 'Voltou a ser devido por estorno',
  payment: 'Recebido', payment_voided: 'Recebimento anulado', written_off: 'Baixado', write_off_reverted: 'Baixa revertida',
  recovery: 'Recuperado', recovery_voided: 'Recuperação anulada',
}

function line(move: DebtRecord['history'][number]) {
  const kind = move.classification ? ` (${NAMES[move.classification].toLowerCase()})` : ''
  const why = move.reason ? ` ${move.reason}${move.by ? `, por ${move.by}` : ''}. Evidência: ${move.evidence}.` : ''
  return { at: move.at, text: `${MOVES[move.kind] ?? 'Atualizada'}${kind}: ${formatPrice(move.cents)}.${why}` }
}

type Undo = DebtRecord['undo'][number]
type Picked = { id: string } & ({ action: 'write-off' | 'receive' } | { action: 'revert'; undo: string })
type Decision = ReturnType<typeof useDecision<Picked>>

function WriteOff({ debt, decision }: { debt: DebtRecord; decision: Decision }) {
  const [chosen, setChosen] = useState<Classification | null>(null)
  const after = (of: Classification) => chosen === null ? null : debt[of === 'prejuizo' ? 'loss' : 'courtesy'] + (chosen === of ? debt.pending : 0)
  return (
    <Confirm title={`Dar baixa em ${formatPrice(debt.pending)}?`} action="Confirmar baixa" error={decision.error} sending={decision.sending}
      busy={decision.busy} onClose={decision.close}
      onConfirm={(reason, evidence) => void decision.confirm({ kind: 'write-off', id: debt.id, classification: chosen, reason, evidence }, 'Baixa registrada.')}>
      <p>{debt.spot}. O valor não conta como recebido e a comanda não é reaberta.</p>
      <fieldset className="space-y-2">
        <legend className="font-semibold">Classificação</legend>
        {(['prejuizo', 'cortesia'] as const).map((value) => (
          <label key={value} className="flex min-h-12 items-center gap-3 rounded-control border border-field px-4 py-2">
            <input type="radio" name="classification" required checked={chosen === value} onChange={() => setChosen(value)} />
            <span><strong>{NAMES[value]}</strong>: {MEANING[value]}</span>
          </label>
        ))}
      </fieldset>
      <Changes rows={[
        ['Pendente', debt.pending, 0],
        ['Prejuízo', debt.loss, after('prejuizo')],
        ['Cortesia', debt.courtesy, after('cortesia')],
        ['Recebido', debt.received, debt.received],
      ]} />
    </Confirm>
  )
}

function Receive({ debt, decision }: { debt: DebtRecord; decision: Decision }) {
  const [method, setMethod] = useState('')
  const [amount, setAmount] = useState('')
  const max = debt.pending + debt.loss
  const cents = typed(amount, max)
  // O dinheiro cobre primeiro o que está pendente e depois o prejuízo.
  const toPending = Math.min(cents ?? 0, debt.pending)
  const submit = (reason: string, evidence: string) => {
    if (!cents) return decision.setError(`Digite um valor de até ${formatPrice(max)}.`)
    const body = { kind: 'receive-debt', id: debt.id, method, cents }
    void decision.confirm({ ...body, key: decision.keyFor(body), reason, evidence }, 'Recebimento registrado.')
  }
  const recovery = debt.pending === 0
  return (
    <Confirm title={recovery ? `Registrar recuperação de ${debt.spot}` : `Receber pendência de ${debt.spot}`} action="Confirmar recebimento"
      error={decision.error} sending={decision.sending} busy={decision.busy} onClose={decision.close} onConfirm={submit}>
      <p>O pagamento entra na comanda original, sem reabri-la. Aceita até {formatPrice(max)}.</p>
      <Field label="Valor recebido (R$)" value={amount} onChange={(e) => setAmount(e.target.value)} required {...CASH_INPUT} autoComplete="off" />
      <Select label="Forma de recebimento" value={method} onChange={(e) => setMethod(e.target.value)} required>
        <option value="" disabled>Escolha</option>
        <option value="cash">Dinheiro</option>
        <option value="card">Cartão</option>
        <option value="pix">Pix</option>
      </Select>
      <Changes rows={[
        ['Pendente', debt.pending, cents && debt.pending - toPending],
        ['Prejuízo', debt.loss, cents && debt.loss - (cents - toPending)],
        ['Recebido', debt.received, cents && debt.received + cents],
      ]} />
    </Confirm>
  )
}

function Revert({ debt, undo, decision }: { debt: DebtRecord; undo: Undo; decision: Decision }) {
  const writeOff = undo.kind === 'write_off'
  const lossAfter = debt.loss + (writeOff ? (undo.classification === 'prejuizo' ? -undo.cents : 0) : undo.backToLoss)
  return (
    <Confirm title={`Reverter ${writeOff ? 'a baixa' : 'o recebimento'} de ${formatPrice(undo.cents)}?`} action="Confirmar reversão"
      error={decision.error} sending={decision.sending} busy={decision.busy} onClose={decision.close}
      onConfirm={(reason, evidence) => void decision.confirm({ kind: 'revert', id: undo.id, reason, evidence }, 'Decisão revertida.')}>
      <p>{debt.spot}. A comanda não é reaberta e o registro original permanece.</p>
      <Changes rows={[
        ['Pendente', debt.pending, debt.pending + undo.cents - (writeOff ? 0 : undo.backToLoss)],
        ['Prejuízo', debt.loss, lossAfter],
        ['Cortesia', debt.courtesy, debt.courtesy - (undo.classification === 'cortesia' ? undo.cents : 0)],
        ['Recebido', debt.received, debt.received - (writeOff ? 0 : undo.cents)],
      ]} />
      <p className={WARNING}>{writeOff ? 'O valor volta a ficar pendente.' : 'O pagamento registrado é anulado.'}</p>
    </Confirm>
  )
}

const SECTIONS = [
  { id: 'debts', title: 'Pendências abertas', label: 'Pendência', empty: 'Nenhuma pendência aberta.', in: (d: DebtRecord) => d.pending > 0 },
  { id: 'written-off', title: 'Pendências baixadas', label: 'Baixa', empty: 'Nenhuma pendência baixada.', in: (d: DebtRecord) => d.pending === 0 && d.loss + d.courtesy > 0 },
  { id: 'received', title: 'Pendências recebidas', label: 'Recebimento', empty: null, in: (d: DebtRecord) => d.pending + d.loss + d.courtesy === 0 },
]

export function Debts({ establishmentId, debts }: { establishmentId: string; debts: DebtRecord[] }) {
  const decision = useDecision<Picked>(establishmentId)
  const { picked, pick, busy } = decision
  const debt = picked && debts.find((d) => d.id === picked.id)
  const undo = picked?.action === 'revert' ? debt?.undo.find((u) => u.id === picked.undo) : undefined

  return (
    <div className="mt-8 space-y-8">
      {decision.notice}
      {SECTIONS.map((section) => {
        const list = debts.filter(section.in)
        if (list.length === 0 && !section.empty) return null
        return (
          <section key={section.id} aria-labelledby={section.id} className="space-y-3">
            <h2 id={section.id} className="text-2xl font-bold">{section.title}</h2>
            {list.length === 0 ? <p className="text-muted">{section.empty}</p> : (
              <ul className="space-y-4">
                {list.map((item) => (
                  <li key={item.id} aria-label={`${section.label} de ${item.spot}`} className="card space-y-3">
                    <p className="flex flex-wrap justify-between gap-2">
                      <span className="font-bold">{item.spot}, {age(item.minutes)}</span>
                      {item.pending > 0 && <strong>{formatPrice(item.pending)}</strong>}
                    </p>
                    {(item.loss > 0 || item.courtesy > 0) && (
                      <p className="flex flex-wrap gap-2">
                        {item.loss > 0 && <Badge tone="bad">Prejuízo de {formatPrice(item.loss)}</Badge>}
                        {item.courtesy > 0 && <Badge>Cortesia de {formatPrice(item.courtesy)}</Badge>}
                      </p>
                    )}
                    {item.history[0] && <p className="text-base">{item.history[0].reason}{item.history[0].by ? `, por ${item.history[0].by}` : ''}. Evidência: {item.history[0].evidence}.</p>}
                    {item.charges > 0 && <p className="text-base text-muted">Ainda há pagamento online em verificação nesta comanda. Resolva a cobrança antes de receber ou dar baixa.</p>}
                    {item.charges === 0 && item.pending > 0 && (
                      <div className="grid grid-cols-2 gap-2">
                        <Button type="button" disabled={busy} aria-haspopup="dialog" onClick={() => pick({ id: item.id, action: 'receive' })}>Receber</Button>
                        <Button type="button" variant="danger" disabled={busy} aria-haspopup="dialog" onClick={() => pick({ id: item.id, action: 'write-off' })}>Dar baixa</Button>
                      </div>
                    )}
                    {/* Cortesia não se recebe na mão: antes, reverte-se a baixa. */}
                    {item.charges === 0 && item.pending === 0 && item.loss > 0 && (
                      <Button type="button" className="w-full" disabled={busy} aria-haspopup="dialog" onClick={() => pick({ id: item.id, action: 'receive' })}>Registrar recuperação</Button>
                    )}
                    {item.undo.map((u) => (
                      <Button key={u.id} type="button" variant="secondary" className="w-full" disabled={busy} aria-haspopup="dialog"
                        onClick={() => pick({ id: item.id, action: 'revert', undo: u.id })}>
                        Reverter {u.kind === 'write_off' ? 'baixa' : 'recebimento'} de {formatPrice(u.cents)}
                      </Button>
                    ))}
                    <History lines={item.history.map(line)} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        )
      })}
      {debt && picked.action === 'write-off' && <WriteOff key={debt.id} debt={debt} decision={decision} />}
      {debt && picked.action === 'receive' && <Receive key={debt.id} debt={debt} decision={decision} />}
      {debt && undo && <Revert key={undo.id} debt={debt} undo={undo} decision={decision} />}
    </div>
  )
}
