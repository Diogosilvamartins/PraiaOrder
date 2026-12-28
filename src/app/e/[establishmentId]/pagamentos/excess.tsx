'use client'
import { useState } from 'react'
import { Button, Field, Select, TextArea } from '@/components/ui'
import { today } from '@/features/day'
import { CASH_INPUT, formatPrice } from '@/features/money'
import type { ExcessRecord, Watch } from '@/features/online-payment/resolve'
import { age, Confirm, WARNING } from './cases'
import { Changes, History, typed, useDecision } from './debts'

const ORIGINS = { overpaid: '', legacy: ', de antes da atualização', duplicate_order: ', segunda cobrança aprovada' }
const MOVES: Record<string, string> = {
  opened: 'Registrado', changed: 'Valor atualizado', extinct: 'Extinto: o valor passou a ser devido ou foi estornado',
  returned: 'Devolvido', destined: 'Destinado', returned_reverted: 'Devolução revertida', destined_reverted: 'Destinação revertida',
}
const DISPUTED = 'Há pagamento em contestação no Mercado Pago. Se devolver, o valor pode sair 2 vezes.'

function line(move: ExcessRecord['history'][number]) {
  const destined = move.destination ? ` Destinação: ${move.destination}. Autorização em ${move.date}: ${move.consent}.` : ''
  const returned = move.kind === 'returned' ? ` Em ${move.date}.` : ''
  const why = move.reason ? ` ${move.reason}${move.by ? `, por ${move.by}` : ''}. Evidência: ${move.evidence}.` : ''
  return { at: move.at, text: `${MOVES[move.kind] ?? 'Atualizado'}: ${formatPrice(move.cents)}.${destined}${returned}${why}` }
}

type Outcome = 'returned' | 'destined'
type Undo = ExcessRecord['undo'][number]
type Picked = { id: string } & ({ action: Outcome } | { action: 'revert'; undo: string })
type Decision = ReturnType<typeof useDecision<Picked>>

/** Devolução ou destinação. Nenhum campo vem preenchido nem marcado. */
function Resolve({ item, outcome, decision }: { item: ExcessRecord; outcome: Outcome; decision: Decision }) {
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState('')
  const [date, setDate] = useState('')
  const [destination, setDestination] = useState('')
  const [consent, setConsent] = useState('')
  const cents = typed(amount, item.cents)
  const returning = outcome === 'returned'
  const submit = (reason: string, evidence: string) => {
    if (!cents) return decision.setError(`Digite um valor de até ${formatPrice(item.cents)}.`)
    const body = { kind: 'resolve-excess', id: item.id, outcome, cents, date, ...(returning ? { method } : { destination, consent }) }
    void decision.confirm({ ...body, key: decision.keyFor(body), reason, evidence }, returning ? 'Devolução registrada.' : 'Destinação registrada.')
  }
  return (
    <Confirm title={`Registrar ${returning ? 'devolução' : 'destinação autorizada'} de ${item.spot}`}
      action={returning ? 'Confirmar devolução' : 'Confirmar destinação'}
      error={decision.error} sending={decision.sending} busy={decision.busy} onClose={decision.close} onConfirm={submit}>
      {returning && item.disputed && <p className={WARNING}>{DISPUTED}</p>}
      <p className={returning ? undefined : WARNING}>
        {returning
          ? 'O app não faz o estorno: registre só o que já foi devolvido.'
          : 'O nome e o WhatsApp informados na mesa não são autorização. Descreva como o cliente autorizou este valor para esta destinação.'}
      </p>
      <Field label="Valor (R$)" value={amount} onChange={(e) => setAmount(e.target.value)} required {...CASH_INPUT} autoComplete="off" />
      {returning ? (
        <Select label="Meio da devolução" value={method} onChange={(e) => setMethod(e.target.value)} required>
          <option value="" disabled>Escolha</option>
          <option value="cash">Dinheiro</option>
          <option value="card">Cartão</option>
          <option value="pix">Pix</option>
          <option value="mercado_pago">Mercado Pago</option>
        </Select>
      ) : (
        <>
          <TextArea label="Destinação" value={destination} onChange={(e) => setDestination(e.target.value)} required minLength={10} maxLength={500} />
          <TextArea label="Como o cliente autorizou" value={consent} onChange={(e) => setConsent(e.target.value)} required minLength={10} maxLength={500} />
        </>
      )}
      <Field label={returning ? 'Data da devolução' : 'Data da autorização'} type="date" value={date} onChange={(e) => setDate(e.target.value)} required max={today()} />
      <Changes rows={[
        ['Sem desfecho', item.cents, cents && item.cents - cents],
        returning ? ['Devolvido', item.returned, cents && item.returned + cents] : ['Destinado', item.destined, cents && item.destined + cents],
      ]} />
    </Confirm>
  )
}

function Revert({ item, undo, decision }: { item: ExcessRecord; undo: Undo; decision: Decision }) {
  const returned = undo.kind === 'returned'
  return (
    <Confirm title={`Reverter a ${returned ? 'devolução' : 'destinação'} de ${formatPrice(undo.cents)}?`} action="Confirmar reversão"
      error={decision.error} sending={decision.sending} busy={decision.busy} onClose={decision.close}
      onConfirm={(reason, evidence) => void decision.confirm({ kind: 'revert', id: undo.id, reason, evidence }, 'Decisão revertida.')}>
      <p>{item.spot}. O registro original permanece.</p>
      <Changes rows={[
        ['Sem desfecho', undo.openBefore, undo.openAfter],
        returned ? ['Devolvido', item.returned, item.returned - undo.cents] : ['Destinado', item.destined, item.destined - undo.cents],
      ]} />
      <p className={WARNING}>O valor volta a ficar sem desfecho.</p>
    </Confirm>
  )
}

export function ExcessList({ establishmentId, excess, over, owner }: { establishmentId: string; excess: ExcessRecord[]; over: Watch['over']; owner: boolean }) {
  const decision = useDecision<Picked>(establishmentId)
  const { picked, pick, busy } = decision
  const item = picked && excess.find((x) => x.id === picked.id)
  const undo = picked?.action === 'revert' ? item?.undo.find((u) => u.id === picked.undo) : undefined
  const open = excess.filter((x) => x.cents > 0)
  const done = excess.filter((x) => x.cents === 0)

  const card = (x: ExcessRecord) => (
    <li key={x.id} aria-label={`Excedente de ${x.spot}`} className="card space-y-3">
      <p className="flex flex-wrap justify-between gap-2">
        <span className="font-bold">{x.spot}, {age(x.minutes)}{ORIGINS[x.origin]}</span>
        {x.cents > 0 && <strong>{formatPrice(x.cents)} a mais</strong>}
      </p>
      {(x.returned > 0 || x.destined > 0) && (
        <p className="text-base text-muted">Devolvido: {formatPrice(x.returned)}. Destinado: {formatPrice(x.destined)}.</p>
      )}
      {x.disputed && <p className={WARNING}>{DISPUTED}</p>}
      {x.cents > 0 && (
        <>
          {!owner && x.ownerOnly && <p className="text-base text-muted">Só o dono pode registrar a devolução.</p>}
          {(owner || !x.ownerOnly) && (
            <Button type="button" className="w-full" disabled={busy} aria-haspopup="dialog" onClick={() => pick({ id: x.id, action: 'returned' })}>Registrar devolução</Button>
          )}
          <Button type="button" variant="secondary" className="w-full" disabled={busy} aria-haspopup="dialog" onClick={() => pick({ id: x.id, action: 'destined' })}>Registrar destinação autorizada</Button>
        </>
      )}
      {x.undo.map((u) => (
        <Button key={u.id} type="button" variant="secondary" className="w-full" disabled={busy} aria-haspopup="dialog"
          onClick={() => pick({ id: x.id, action: 'revert', undo: u.id })}>
          Reverter {u.kind === 'returned' ? 'devolução' : 'destinação'} de {formatPrice(u.cents)}
        </Button>
      ))}
      <History lines={x.history.map(line)} />
    </li>
  )

  return (
    <div className="mt-8 space-y-8">
      {decision.notice}
      <section aria-labelledby="excess" className="space-y-3">
        <h2 id="excess" className="text-2xl font-bold">Excedentes</h2>
        {open.length + over.length === 0 ? <p className="text-muted">Nenhuma comanda paga acima do total.</p> : (
          <ul className="space-y-4">
            {open.map(card)}
            {/* Ainda sem registro de excedente: não há o que fazer por aqui. */}
            {over.map((x) => (
              <li key={x.tabId} className="card flex flex-wrap justify-between gap-2">
                <span className="font-bold">{x.spot}, {age(x.minutes)}</span><strong>{formatPrice(x.cents)} a mais</strong>
              </li>
            ))}
          </ul>
        )}
      </section>
      {done.length > 0 && (
        <section aria-labelledby="excess-done" className="space-y-3">
          <h2 id="excess-done" className="text-2xl font-bold">Excedentes resolvidos</h2>
          <ul className="space-y-4">{done.map(card)}</ul>
        </section>
      )}
      {item && item.cents > 0 && (picked.action === 'returned' || picked.action === 'destined') && (
        <Resolve key={`${item.id}:${picked.action}`} item={item} outcome={picked.action} decision={decision} />
      )}
      {item && undo && <Revert key={undo.id} item={item} undo={undo} decision={decision} />}
    </div>
  )
}
