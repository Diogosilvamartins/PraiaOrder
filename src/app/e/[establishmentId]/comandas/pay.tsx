'use client'
import Link from 'next/link'
import { useRef, useState, type ReactNode } from 'react'
import { ReasonButton } from '@/components/reason-button'
import { Button, Field } from '@/components/ui'
import { useAct } from '@/components/use-act'
import type { ProtectionLevel } from '@/features/messages'
import { formatPrice, parsePrice, PRICE_INPUT } from '@/features/money'
import { billsFor } from '@/features/pdv/math'
import type { OnlineNotice, TabPerson } from '@/features/service/staff'

const METHODS = [['cash', 'Dinheiro'], ['card', 'Cartão'], ['pix', 'Pix']] as const
const PARTS = [['all', 'Tudo'], ['half', 'Metade'], ['people', 'Por pessoas'], ['typed', 'Outro valor']] as const
type Part = (typeof PARTS)[number][0]
const ROUND = 'grid size-12 shrink-0 place-items-center rounded-full border border-field bg-white text-2xl font-bold disabled:opacity-40'

/** O que fica à vista depois que a confirmação do cancelamento fecha. */
const CANCEL_RESULTS: Record<string, string> = {
  ok: 'Pix cancelado. O valor foi liberado.',
  waiting: 'Cancelamento não confirmado. O valor continua reservado.',
  paid: 'Este Pix já foi pago. Confira os valores.',
  stale: 'A cobrança mudou antes da sua ação. Confira os valores.',
}

/**
 * Aviso de que há pagamento online sem resultado, antes de receber (UI-03 e UI-08). Em `completa`, o reservado não
 * é recebido; nos outros níveis, só informa. Cancelar o Pix é de dono e gerente; o banco só manda o id para eles.
 */
export function Verifying({ establishmentId, spot, online, level, total, paid, courier = false }: {
  establishmentId: string; spot: string; online: OnlineNotice; level: ProtectionLevel; total?: number; paid?: number
  /** O entregador não recebe orientação sobre valores a receber, só para não cobrar. */ courier?: boolean
}) {
  const [result, setResult] = useState('')
  const outcome = CANCEL_RESULTS[result] && <p role="status" className="font-semibold">{CANCEL_RESULTS[result]}</p>
  if (online.reserved <= 0) return outcome || null
  const rows = [['Total', total], ['Pago', paid], ['Reservado', online.reserved], ['Disponível', online.available]] as const
  const full = level === 'completa'
  const title = `Pagamento online em ${full ? 'confirmação' : 'verificação'}`
  const warning = full ? '. Não cobre de novo' : courier ? '. Não cobre de novo: fale com um responsável' : ''
  return (
    <div role="group" aria-label={title} className="space-y-2 rounded-control bg-warn-soft p-3 text-warn">
      <p className="font-bold">{title}{warning}</p>
      <dl>
        {rows.map(([label, cents]) => cents !== undefined && !(courier && full && label === 'Disponível') && (
          <div key={label} className="flex justify-between gap-3"><dt>{label}</dt><dd className="font-semibold">{formatPrice(cents)}</dd></div>
        ))}
      </dl>
      {!courier && <p className="font-semibold">{full ? 'O valor reservado não pode ser recebido até o pagamento online ter resultado.' : 'Receber o valor reservado pode cobrar o cliente 2 vezes.'}</p>}
      {online.pix === null
        ? online.pixOpen && <p>{courier ? 'Peça a um responsável para cancelar este Pix' : 'Para cancelar este Pix, chame o dono ou gerente.'}</p>
        : online.pix.map((pix) => (
          <ReasonButton
            key={pix.id} establishmentId={establishmentId} body={{ kind: 'cancel-pix', id: pix.id }} className="w-full" onResult={setResult}
            question={`Cancelar o Pix de ${formatPrice(pix.cents)} de ${spot}?`}
            warning="O valor só é liberado quando o Mercado Pago confirmar. Avise o cliente para não pagar o código antigo."
          >
            Cancelar Pix de {formatPrice(pix.cents)}
          </ReasonButton>
        ))}
      {outcome}
    </div>
  )
}

/** O que voltou a ser devido por estorno, sempre à parte do valor sugerido (UI-03). */
export function RefundBalance({ cents, children }: { cents: number; children: ReactNode }) {
  return (
    <div role="group" aria-label="Saldo por estorno" className="space-y-2 rounded-control border border-warn p-3">
      <p className="flex justify-between gap-3 font-bold"><span>Saldo por estorno</span><span>{formatPrice(cents)}</span></p>
      {children}
    </div>
  )
}

/** Escolhe de quem ou quanto (já vem "Tudo") e toca em como a pessoa pagou. Em dinheiro, o troco sai pronto. */
export function Pay({ establishmentId, tabId, spot, paid, due, people, online, level, refundDue, manager }: {
  establishmentId: string; tabId: string; spot: string; paid: number; due: number; people: TabPerson[]; online: OnlineNotice
  level: ProtectionLevel; /** Parte de `due` que voltou a ser devida por estorno. */ refundDue: number; /** Dono ou gerente. */ manager: boolean
}) {
  const { send: act, busy, error: failed } = useAct(establishmentId)
  const [payer, setPayer] = useState<string | null>(null)
  const [part, setPart] = useState<Part | 'refund'>('all')
  const [heads, setHeads] = useState(2)
  const [typed, setTyped] = useState('')
  const [cash, setCash] = useState(false)
  const [given, setGiven] = useState('')
  const [error, setError] = useState('')
  // A mesma chave para repetir o mesmo recebimento sem resposta; muda quando o que já foi pago muda.
  const attempt = useRef({ what: '', key: '' })
  const person = people.find((p) => p.id === payer && p.due > 0)
  // Em `completa`, o que está reservado não é recebido. O saldo por estorno fica fora da sugestão em qualquer nível.
  const limited = level === 'completa' && online.reserved > 0
  const ceiling = limited ? Math.min(due, online.available) : due
  const suggested = Math.max(0, ceiling - refundDue)
  const cents = person ? Math.min(person.due, suggested)
    : part === 'typed' ? parsePrice(typed)
    : part === 'refund' ? Math.min(refundDue, ceiling)
    : Math.ceil(suggested / { all: 1, half: 2, people: heads }[part])
  const valid = cents !== null && cents > 0 && cents <= ceiling
  const refusal = () => refundDue > 0 && suggested === 0 && part !== 'typed' && part !== 'refund'
    ? 'Não há consumo a receber além do saldo por estorno.'
    : limited
    ? `${formatPrice(online.reserved)} estão em pagamento online em confirmação. Receba até ${formatPrice(ceiling)}.`
    : `Digite um valor até ${formatPrice(due)}.`
  const from = person?.name ?? spot
  const pick = (change: () => void) => { change(); setCash(false); setError('') }

  const receive = async (method: string, received?: number) => {
    if (!valid) return setError(refusal())
    const what = `${paid}:${method}:${cents}:${person?.id}:${received}`
    if (attempt.current.what !== what) attempt.current = { what, key: crypto.randomUUID() }
    setError('')
    const result = await act({ kind: 'pay', id: tabId, method, cents, key: attempt.current.key, payer: person?.id, received })
    if (result === 'bad') {
      setError(level === 'completa' ? 'O valor passa do disponível: há pagamento online em confirmação. Confira e toque de novo.' : 'Valor maior que o que falta. Confira e toque de novo.')
    }
    if (!result || result === 'bad') return
    attempt.current = { what: '', key: '' }
    // Na divisão por pessoas, a próxima já vem com uma a menos.
    if (part === 'people' && heads > 2) setHeads(heads - 1)
    else setPart('all')
    setPayer(null)
    setTyped('')
    setGiven('')
    setCash(false)
  }
  const ask = (method: string, name: string) => {
    if (window.confirm(`Recebeu ${formatPrice(cents!)} em ${name.toLowerCase()} de ${from}?`)) void receive(method)
  }

  const gave = parsePrice(given)
  const owing = people.filter((p) => p.due > 0)
  const notice = <Verifying establishmentId={establishmentId} spot={spot} online={online} level={level} total={paid + due} paid={paid} />
  const balance = refundDue > 0 && (
    <RefundBalance cents={refundDue}>
      {!manager ? <p>Voltou a ser devido por devolução. Para receber ou liberar este saldo, chame o dono ou gerente.</p> : (
        <>
          <p>Voltou a ser devido por devolução e não entra no valor sugerido.</p>
          {ceiling > 0 && (
            <Button type="button" variant="secondary" className="w-full" aria-pressed={part === 'refund'} onClick={() => pick(() => { setPayer(null); setPart('refund') })}>
              Receber o saldo por estorno
            </Button>
          )}
          <p className="text-base text-muted">
            Sem outro valor a receber, dá para <Link href={`/e/${establishmentId}/comandas`} className="font-bold underline">liberar a mesa com pendência em Comandas</Link>.
          </p>
        </>
      )}
    </RefundBalance>
  )
  if (ceiling <= 0) {
    return (
      <div className="space-y-3">
        {notice}
        {balance}
        <p className="font-semibold">Não há valor a receber agora: tudo o que falta está em pagamento online em confirmação.</p>
      </div>
    )
  }
  return (
    <div className="space-y-3">
      {notice}
      {balance}
      {owing.length > 0 && people.filter((p) => p.cents > 0).length > 1 && (
        <div role="group" aria-label="De quem" className="flex flex-wrap gap-2">
          {[null, ...owing].map((p) => {
            const on = (p?.id ?? null) === (person?.id ?? null)
            return (
              <button key={p?.id ?? 'all'} type="button" aria-pressed={on} onClick={() => pick(() => setPayer(p?.id ?? null))}
                className={`min-h-12 rounded-full border px-4 font-semibold ${on ? 'border-brand bg-brand text-white' : 'border-field bg-white'}`}>
                {p ? `${p.name} ${formatPrice(p.due)}` : 'Mesa toda'}
              </button>
            )
          })}
        </div>
      )}
      {!person && (
        <div role="group" aria-label="Quanto" className="grid grid-cols-2 gap-2">
          {PARTS.map(([value, label]) => (
            <Button key={value} type="button" className="px-1!" variant={part === value ? 'primary' : 'secondary'} aria-pressed={part === value} onClick={() => pick(() => setPart(value))}>{label}</Button>
          ))}
        </div>
      )}
      {!person && part === 'people' && (
        <div className="flex items-center justify-center gap-4">
          <button type="button" className={ROUND} aria-label="Uma pessoa a menos" disabled={heads <= 2} onClick={() => pick(() => setHeads(heads - 1))}>−</button>
          <strong aria-live="polite" className="text-xl">{heads} pessoas</strong>
          <button type="button" className={ROUND} aria-label="Uma pessoa a mais" disabled={heads >= 50} onClick={() => pick(() => setHeads(heads + 1))}>+</button>
        </div>
      )}
      {!person && part === 'typed' && <Field label="Valor recebido" value={typed} onChange={(e) => pick(() => setTyped(e.target.value))} {...PRICE_INPUT} />}
      <p className="font-semibold">Receber {valid ? formatPrice(cents) : '...'}{person ? ` de ${person.name}` : part === 'people' ? ' de cada um' : ''} em:</p>
      <div className="grid grid-cols-3 gap-2">
        {METHODS.map(([method, name]) => (
          <Button key={method} type="button" className="px-1!" variant={cash && method !== 'cash' ? 'secondary' : 'primary'} aria-label={`Receber em ${name.toLowerCase()} de ${from}`} disabled={busy}
            onClick={() => {
              if (!valid) return setError(refusal())
              if (method === 'cash') setCash(!cash)
              else ask(method, name)
            }}>{name}</Button>
        ))}
      </div>
      {cash && valid && (
        <div role="group" aria-label={`Quanto ${from} deu`} className="space-y-2 rounded-control bg-brand-soft p-3">
          <p className="font-semibold">Quanto a pessoa deu? O toque registra.</p>
          <div className="grid grid-cols-2 gap-2">
            {billsFor(cents).map((note) => (
              <Button key={note} type="button" variant="secondary" className="flex-col gap-0! px-1! py-2" disabled={busy} onClick={() => void receive('cash', note)}>
                {formatPrice(note)}<span className="text-base font-normal">{note === cents ? 'Sem troco' : `Troco ${formatPrice(note - cents)}`}</span>
              </Button>
            ))}
          </div>
          <Field label="Outro valor em dinheiro" value={given} onChange={(e) => setGiven(e.target.value)} {...PRICE_INPUT} />
          {given && (
            <Button type="button" disabled={busy || gave === null || gave < cents} onClick={() => void receive('cash', gave!)}>
              {gave === null || gave < cents ? `Precisa ser ${formatPrice(cents)} ou mais` : `Receber, troco ${formatPrice(gave - cents)}`}
            </Button>
          )}
        </div>
      )}
      {(error || failed) && <p role="alert" className="font-semibold text-price">{error || failed}</p>}
    </div>
  )
}
