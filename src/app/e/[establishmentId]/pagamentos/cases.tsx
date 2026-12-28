'use client'
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Badge, Button, Empty, Field, Notice } from '@/components/ui'
import { formatPrice } from '@/features/money'
import type { Case, Decided, MoneyResult } from '@/features/online-payment/resolve'
import { useMoney } from './use-money'

/** A idade de um registro, na maior unidade inteira. */
export const age = (minutes: number) => {
  if (minutes < 60) return `há ${minutes} min`
  if (minutes < 24 * 60) return `há ${Math.floor(minutes / 60)} h`
  const days = Math.floor(minutes / (24 * 60))
  return days === 1 ? 'há 1 dia' : `há ${days} dias`
}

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
  dispute_unmatched: 'Contestação a conferir: os dados da ordem não bastam para registrar o pagamento.',
  duplicate_order: 'O Mercado Pago tem mais de uma ordem para esta cobrança.',
  account_unavailable: 'A conta do Mercado Pago que gerou esta cobrança não está conectada. Confira no extrato dela.',
}
const NAMES: Record<Decision, string> = { charged: 'cobrado', not_charged: 'não cobrado' }
export const NO_ANSWER = 'Sem resposta. Confira a lista antes de tentar de novo.'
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

/** Como a comanda está e como fica depois da ação. */
function Values({ total, paid, reserved, paidAfter, reservedAfter }: { total: number; paid: number; reserved: number; paidAfter: number; reservedAfter: number }) {
  const available = (paid: number, reserved: number) => Math.max(0, total - paid - reserved)
  const rows = [
    ['Total', total, total],
    ['Pago', paid, paidAfter],
    ['Reservado', reserved, reservedAfter],
    ['Disponível para receber', available(paid, reserved), available(paidAfter, reservedAfter)],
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
      {paidAfter > total && <p className="font-semibold text-price">A comanda fica com {formatPrice(paidAfter - total)} pagos a mais.</p>}
    </>
  )
}

/** A confirmação de uma ação financeira: nada é enviado sem justificativa e referência da evidência. */
export function Confirm({ title, action, children, error, sending, busy, onClose, onConfirm }: {
  title: string; action: string; children: ReactNode; error: string; sending: boolean; busy: boolean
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
        <h2 id={heading} className="text-2xl font-bold">{title}</h2>
        {children}
        <Field label="Justificativa" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={10} maxLength={500} autoComplete="off" />
        <Field label="Referência da evidência" value={evidence} onChange={(e) => setEvidence(e.target.value)} required minLength={10} maxLength={500} autoComplete="off" />
        <p className="text-base text-muted">Ficam registradas com o seu nome. Não digite número de cartão nem documento.</p>
        {error && <p role="alert" className="text-base font-semibold text-price">{error}</p>}
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="secondary" disabled={sending} onClick={() => dialog.current!.close()}>Voltar</Button>
          <Button type="submit" variant="danger" disabled={busy}>{sending ? 'Enviando…' : action}</Button>
        </div>
      </form>
    </dialog>
  )
}

export const WARNING = 'rounded-control bg-warn-soft p-3 font-semibold text-warn'

export function Cases({ establishmentId, cases, decided }: { establishmentId: string; cases: CaseView[]; decided: Decided[] }) {
  const { send, sending, busy } = useMoney(establishmentId)
  // Fica aqui, e não no cartão: o caso resolvido sai da lista.
  const [notice, setNotice] = useState<{ message: string; good?: boolean }>({ message: '' })
  const [picked, setPicked] = useState<Picked | null>(null)
  const [error, setError] = useState('')
  const open = picked && cases.find((c) => c.id === picked.id)
  const [undoing, setUndoing] = useState<string | null>(null)
  const undo = decided.find((d) => d.id === undoing)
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

  const revert = async (reason: string, evidence: string) => {
    setError('')
    const answer = await send({ kind: 'revert', id: undoing, reason, evidence })
    if (!answer) return setError(NO_ANSWER)
    if (answer.result === 'bad') return setError(FAILURES.bad!)
    // Anular um recebimento tem limite de dia e caixa para o gerente.
    if (answer.result === 'forbidden') return setError('Você não pode fazer isso agora. Chame o dono.')
    setNotice(answer.result === 'ok' ? { message: 'Decisão revertida.', good: true } : { message: FAILURES[answer.result] ?? NO_ANSWER })
    setUndoing(null)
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
      {decided.length > 0 && (
        <section aria-labelledby="decided" className="space-y-3">
          <h2 id="decided" className="text-2xl font-bold">Decisões que podem ser revertidas</h2>
          <ul className="space-y-4">
            {decided.map((item) => (
              <li key={item.id} aria-label={`Decisão sobre ${item.spot}`} className="card space-y-2">
                <p className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold">{item.spot}, {age(item.minutes)}</span>
                  <Badge>{item.decision === 'charged' ? 'Cobrado' : 'Não cobrado'}</Badge>
                </p>
                <p className="text-2xl font-bold">{formatPrice(item.cents)}</p>
                <p className="text-base">{item.reason}{item.by ? `, por ${item.by}` : ''}. Evidência: {item.evidence}.</p>
                <Button type="button" variant="secondary" disabled={busy} aria-haspopup="dialog"
                  onClick={() => { setError(''); setNotice({ message: '' }); setUndoing(item.id) }}>Reverter</Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {open && (
        <Confirm key={`${picked.id}:${picked.decision}`} title={`Marcar ${formatPrice(open.cents)} como ${NAMES[picked.decision]}?`} action="Confirmar decisão"
          error={error} sending={sending} busy={busy} onClose={() => setPicked(null)} onConfirm={(reason, evidence) => void decide(reason, evidence)}>
          <p>{open.spot}, {KIND[open.kind]} de {open.created}. A comanda não é reaberta.</p>
          <Values total={open.total} paid={open.paid} reserved={open.reserved}
            paidAfter={open.paid + (picked.decision === 'charged' ? open.cents : 0)} reservedAfter={open.reserved - open.cents} />
          <p className={WARNING}>
            {picked.decision === 'charged'
              ? 'Confirme só se o dinheiro aparecer na conta do Mercado Pago: o pagamento será registrado.'
              : `O valor volta a poder ser cobrado. Confirme só se ele não aparecer na conta do Mercado Pago.${
                open.kind === 'pix' ? ' Se o Pix ainda estiver aberto, confirmar autoriza o app a cancelá-lo antes.' : ''}`}
          </p>
        </Confirm>
      )}
      {undo && (
        <Confirm key={undo.id} title={`Reverter a decisão sobre ${formatPrice(undo.cents)}?`} action="Confirmar reversão"
          error={error} sending={sending} busy={busy} onClose={() => setUndoing(null)} onConfirm={(reason, evidence) => void revert(reason, evidence)}>
          <p>{undo.spot}, marcado como {NAMES[undo.decision]} {age(undo.minutes)}. A comanda não é reaberta.</p>
          <Values total={undo.total} paid={undo.paid} reserved={undo.reserved}
            paidAfter={undo.paid - (undo.decision === 'charged' ? undo.cents : 0)} reservedAfter={undo.reserved + undo.cents} />
          <p className={WARNING}>
            {undo.decision === 'charged' ? 'O pagamento registrado pela decisão é anulado. ' : ''}
            O valor volta a ficar reservado e a cobrança volta para a conciliação.
            {undo.closed ? ' O que ficar em aberto vira pendência.' : ''}
          </p>
        </Confirm>
      )}
    </div>
  )
}
