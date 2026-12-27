'use client'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Badge, Button, Empty, Field, Notice } from '@/components/ui'
import { formatPrice } from '@/features/money'
import type { Case, MoneyResult } from '@/features/online-payment/resolve'
import { useMoney } from './use-money'

/** Um caso como a página entrega: as datas já vêm escritas no fuso das barracas. */
export type CaseView = Omit<Case, 'createdAt' | 'history'> & { created: string; history: { at: string; text: string }[] }

type Decision = 'charged' | 'not_charged'
/** `seen` é o estado que a pessoa via quando abriu a confirmação. */
type Picked = { id: string; decision: Decision; seen: CaseView['state'] }

const KIND = { pix: 'Pix', card: 'Cartão' }
const STATE = { creating: 'Em criação', waiting_pix: 'Aguardando Pix', in_review: 'Em análise', uncertain: 'Sem resposta do Mercado Pago' }
const MARK: Record<string, string> = {
  deadline: 'O prazo venceu sem resultado.',
  partially_refunded: 'Há estorno parcial sem pagamento registrado.',
  charged_back: 'Há contestação sem pagamento registrado.',
  duplicate_order: 'O Mercado Pago tem mais de uma ordem para esta cobrança.',
}
const NAMES: Record<Decision, string> = { charged: 'cobrado', not_charged: 'não cobrado' }
const NO_ANSWER = 'Sem resposta. Confira a lista antes de tentar de novo.'
const FAILURES: Partial<Record<MoneyResult['result'], string>> = {
  forbidden: 'Você não pode fazer isso.',
  stale: 'A cobrança mudou antes da sua ação. Confira a lista.',
  in_review: 'O Mercado Pago confirmou que o pagamento está em análise. Ele não pode ser marcado como não cobrado.',
  bad: 'Escreva de 10 a 500 caracteres em cada campo, sem número de cartão ou documento.',
}

function consulted(answer: MoneyResult) {
  if (!('checked' in answer) || !answer.checked) return 'Nada foi consultado agora. Tente de novo em alguns segundos.'
  return `Consultadas: ${answer.checked}. Resolvidas: ${answer.resolved ?? 0}. Falharam: ${answer.failed ?? 0}.`
}

/** Como a comanda está e como fica depois da decisão. */
function Values({ item, decision }: { item: CaseView; decision: Decision }) {
  const paidAfter = item.paid + (decision === 'charged' ? item.cents : 0)
  const reservedAfter = item.reserved - item.cents
  const available = (paid: number, reserved: number) => Math.max(0, item.total - paid - reserved)
  const rows = [
    ['Total', item.total, item.total],
    ['Pago', item.paid, paidAfter],
    ['Reservado', item.reserved, reservedAfter],
    ['Disponível para receber', available(item.paid, item.reserved), available(paidAfter, reservedAfter)],
  ] as const
  return (
    <>
      <table className="w-full text-base">
        <thead><tr className="text-muted"><td /><th scope="col" className="text-right">Agora</th><th scope="col" className="text-right">Depois</th></tr></thead>
        <tbody>
          {rows.map(([label, now, after]) => (
            <tr key={label} className="border-t border-line">
              <th scope="row" className="py-1 text-left font-semibold">{label}</th>
              <td className="py-1 text-right">{formatPrice(now)}</td>
              <td className="py-1 text-right font-bold">{formatPrice(after)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {paidAfter > item.total && <p className="font-semibold text-price">A comanda fica com {formatPrice(paidAfter - item.total)} pagos a mais.</p>}
    </>
  )
}

/** A confirmação de uma decisão: nada é enviado sem justificativa e referência da evidência. */
function Confirm({ item, decision, error, sending, busy, onClose, onConfirm }: {
  item: CaseView; decision: Decision; error: string; sending: boolean; busy: boolean
  onClose: () => void; onConfirm: (reason: string, evidence: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const [reason, setReason] = useState('')
  const [evidence, setEvidence] = useState('')
  useEffect(() => { dialog.current!.showModal() }, [])
  const submit = (event: FormEvent) => {
    event.preventDefault()
    onConfirm(reason, evidence)
  }

  return (
    // Durante o envio não fecha: é aqui que a falta de resposta aparece.
    <dialog ref={dialog} className="sheet" aria-labelledby={heading} onClose={onClose}
      onCancel={(event) => { if (sending) event.preventDefault() }}
      onClick={(event) => { if (!sending && event.target === dialog.current) dialog.current.close() }}>
      <form className="pb-safe space-y-4 p-5 text-left" onSubmit={submit}>
        <h2 id={heading} className="text-2xl font-bold">Marcar {formatPrice(item.cents)} como {NAMES[decision]}?</h2>
        <p>{item.spot}, {KIND[item.kind]} de {item.created}. A comanda não é reaberta.</p>
        <Values item={item} decision={decision} />
        <p className="rounded-control bg-warn-soft p-3 font-semibold text-warn">
          {decision === 'charged'
            ? 'Confirme só se o dinheiro aparecer na conta do Mercado Pago: o pagamento será registrado.'
            : `O valor volta a poder ser cobrado. Confirme só se ele não aparecer na conta do Mercado Pago.${
              item.kind === 'pix' ? ' Se o Pix ainda estiver aberto, confirmar autoriza o app a cancelá-lo antes.' : ''}`}
        </p>
        <Field label="Justificativa" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={10} maxLength={500} autoComplete="off" />
        <Field label="Referência da evidência" value={evidence} onChange={(e) => setEvidence(e.target.value)} required minLength={10} maxLength={500} autoComplete="off" />
        <p className="text-base text-muted">Ficam registradas com o seu nome. Não digite número de cartão nem documento.</p>
        {error && <p role="alert" className="text-base font-semibold text-price">{error}</p>}
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="secondary" disabled={sending} onClick={() => dialog.current!.close()}>Voltar</Button>
          <Button type="submit" variant="danger" disabled={busy}>{sending ? 'Enviando…' : 'Confirmar decisão'}</Button>
        </div>
      </form>
    </dialog>
  )
}

export function Cases({ establishmentId, cases }: { establishmentId: string; cases: CaseView[] }) {
  const { send, sending, busy } = useMoney(establishmentId)
  // Fica aqui, e não no cartão: o caso resolvido sai da lista.
  const [notice, setNotice] = useState<{ message: string; good?: boolean }>({ message: '' })
  const [picked, setPicked] = useState<Picked | null>(null)
  const [error, setError] = useState('')
  const open = picked && cases.find((c) => c.id === picked.id)
  const top = useRef<HTMLDivElement>(null)
  // Com vários casos, o resultado pode estar fora da vista de quem tocou num cartão lá embaixo.
  useEffect(() => { if (notice.message) top.current!.scrollIntoView({ block: 'nearest' }) }, [notice])

  const pick = (item: CaseView, decision: Decision) => {
    setError('')
    setNotice({ message: '' })
    setPicked({ id: item.id, decision, seen: item.state })
  }
  const reconcile = async (id?: string) => {
    setNotice({ message: '' })
    const answer = await send({ kind: 'reconcile', id })
    if (!answer) return setNotice({ message: NO_ANSWER })
    setNotice(answer.result === 'ok' ? { message: consulted(answer), good: true } : { message: FAILURES[answer.result] ?? NO_ANSWER })
  }
  const decide = async (reason: string, evidence: string) => {
    setError('')
    const answer = await send({ kind: 'resolve', ...picked!, reason, evidence })
    // O que a pessoa digitou continua na tela quando dá para tentar de novo.
    if (!answer) return setError(NO_ANSWER)
    if (answer.result === 'bad') return setError(FAILURES.bad!)
    setNotice(answer.result === 'ok' ? { message: 'Decisão registrada.', good: true } : { message: FAILURES[answer.result] ?? NO_ANSWER })
    setPicked(null)
  }

  return (
    <div className="space-y-4">
      {/* A margem desconta o cabeçalho fixo do celular. */}
      <div ref={top} className="scroll-mt-24"><Notice {...notice} /></div>
      {cases.length === 0 ? (
        <Empty title="Nenhuma cobrança para resolver"><p>Uma cobrança online aparece aqui quando fica sem resultado além do prazo.</p></Empty>
      ) : (
        <>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void reconcile()}>Conciliar todas agora</Button>
          <ul className="space-y-4">
            {cases.map((item) => (
              <li key={item.id} aria-label={`Cobrança de ${item.spot}`} className="card space-y-3">
                <p className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-display text-xl font-bold">{item.spot}</span>
                  <Badge tone="warn">{STATE[item.state]}</Badge>
                </p>
                <p className="text-3xl font-bold">{formatPrice(item.cents)}</p>
                <p className="text-muted">{KIND[item.kind]} de {item.created}. {item.attempts === 1 ? '1 tentativa' : `${item.attempts} tentativas`} desta pessoa na comanda.</p>
                <p className="font-semibold">{MARK[item.mark] ?? 'Precisa de conferência.'}</p>
                {item.inReview && (
                  <p className="rounded-control bg-warn-soft p-3 font-semibold text-warn">
                    Não dá para marcar como não cobrado: o Mercado Pago confirmou que este pagamento está em análise. Espere o resultado ou concilie de novo.
                  </p>
                )}
                <Button type="button" className="w-full" disabled={busy} onClick={() => void reconcile(item.id)}>Conciliar agora</Button>
                <div className="grid grid-cols-2 gap-2">
                  <Button type="button" variant="secondary" disabled={busy} aria-haspopup="dialog" onClick={() => pick(item, 'charged')}>Foi cobrado</Button>
                  {!item.inReview && (
                    <Button type="button" variant="danger" disabled={busy} aria-haspopup="dialog" onClick={() => pick(item, 'not_charged')}>Não foi cobrado</Button>
                  )}
                </div>
                <details>
                  <summary className="flex min-h-12 cursor-pointer items-center font-bold text-brand">Ver histórico</summary>
                  <ol className="space-y-1 border-t border-line pt-2 text-base">
                    {item.history.map((h, i) => <li key={i}><span className="text-muted">{h.at}</span> {h.text}</li>)}
                  </ol>
                </details>
              </li>
            ))}
          </ul>
        </>
      )}
      {open && <Confirm key={`${picked.id}:${picked.decision}`} item={open} decision={picked.decision} error={error} sending={sending} busy={busy}
        onClose={() => setPicked(null)} onConfirm={(reason, evidence) => void decide(reason, evidence)} />}
    </div>
  )
}
