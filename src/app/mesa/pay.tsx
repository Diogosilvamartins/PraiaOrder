'use client'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from '@/components/icons'
import { Button, Notice } from '@/components/ui'
import type { CustomerTab, PaymentView } from '@/features/customer/session'
import { formatPrice } from '@/features/money'
import { CardForm, type TypedCard } from './card-form'
import { EnterCode } from './link-device'

const ERRORS: Record<string, string> = {
  invalid: 'Recarregue a página e tente de novo.',
  waiting: 'Outra pessoa daqui está pagando agora. Espere um pouco ou',
  too_many: 'Muitas tentativas seguidas. Se precisar,',
  off: 'O pagamento pelo celular está desligado. Por favor,',
}
const NEEDS_HELP = ['waiting', 'too_many', 'off']
class Refused extends Error {}

/** O motivo geral de a última tentativa ter acabado sem cobrar (UI-06). */
const ENDED = {
  refused: 'O último pagamento foi recusado. Você pode tentar de novo, com Pix ou outro cartão.',
  expired: 'O último pagamento venceu sem ser pago. Você pode tentar de novo.',
  cancelled: 'O último pagamento foi cancelado. Você pode tentar de novo.',
}

function PixCountdown({ expiresAt, children }: { expiresAt?: number | null; children: ReactNode }) {
  const [seconds, setSeconds] = useState<number | null>(null)

  useEffect(() => {
    if (!expiresAt) return
    let timer: ReturnType<typeof setTimeout>
    const tick = () => {
      const remaining = Math.max(0, expiresAt - Date.now())
      setSeconds(Math.ceil(remaining / 1000))
      if (remaining > 0) timer = setTimeout(tick, remaining % 1000 || 1000)
    }
    function resume() {
      clearTimeout(timer)
      tick()
    }
    tick()
    document.addEventListener('visibilitychange', resume)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [expiresAt])

  if (seconds === 0) {
    return <p role="status">O prazo deste Pix terminou. Se você já pagou, aguarde a confirmação. Não pague de novo.</p>
  }

  return (
    <>
      {seconds !== null && (
        <p role="timer" className="flex items-center justify-center gap-2 font-semibold text-brand">
          <Icon name="clock" className="size-5" />
          Pix expira em
          <span className="text-xl font-bold tabular-nums">
            {String(Math.floor(seconds / 60)).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}
          </span>
        </p>
      )}
      {children}
    </>
  )
}

/** Volta um passo. Fica no canto de cima, à esquerda, do cartão da conta. */
export function BackArrow({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" data-back aria-label="Voltar" onClick={onClick} className="absolute top-2 left-2 flex size-12 items-center justify-center rounded-control text-brand active:scale-95">
      <Icon name="back" className="size-7" />
    </button>
  )
}

/**
 * Quanto pagar e como: Pix por QR Code ou copia e cola, cartão digitado aqui mesmo e, na mesa, maquininha e dinheiro.
 * A confirmação chega sozinha pela consulta periódica da página.
 */
export function Pay({ cardType, startWithCard = false, due, mine = 0, payment, charge, pix, publicKey, onMachine, onCash, url: endpoint = '/mesa/pagar', split = true, linkable = false, help = 'chame o garçom', manager = 'chame o dono ou gerente' }: {
  cardType?: TypedCard['type']
  startWithCard?: boolean
  due: number
  /** Com a proteção ligada, o que já está em confirmação limita o que se paga. */ payment: PaymentView
  /** A parte desta pessoa, quando há mais gente na conta. */ mine?: number
  charge: CustomerTab['charge']
  /** A conta do Mercado Pago está conectada. */ pix: boolean
  publicKey: string | null
  onMachine?: (cents: number) => void
  onCash?: (cents: number) => void
  url?: string
  /** Na mesa dá para pagar qualquer parte e dividir com outras pessoas. */ split?: boolean
  /** Na mesa, quem começou o pagamento em outro aparelho continua neste com um código. */ linkable?: boolean
  /** Com quem falar quando não dá certo. */ help?: string
  /** Quem pode cancelar um Pix. */ manager?: string
}) {
  const router = useRouter()
  // O que a pessoa digitou vale enquanto o que falta for o mesmo; senão o campo volta ao total.
  const [typed, setTyped] = useState<{ due: number; cents: number } | null>(null)
  const [people, setPeople] = useState(1)
  const [again, setAgain] = useState(false)
  const [sending, setSending] = useState(false)
  const [typing, setTyping] = useState(startWithCard && !!publicKey && !payment.attempt)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const { attempt, otherPayment, ended } = payment
  // Uma tentativa apareceu ou acabou: o que a tela lembrava da anterior não vale mais.
  const [last, setLast] = useState(attempt?.state)
  if (last !== attempt?.state) {
    setLast(attempt?.state)
    if (!last || !attempt) {
      setAgain(false)
      setTyping(false)
      // O envio que acabou na hora traz a própria mensagem, que fica.
      if (last !== 'creating') setError('')
    }
  }
  // A mesma chave enquanto o mesmo pedido estiver sem resposta: repetir não cobra de novo.
  const sent = useRef({ what: '', key: '' })

  /** O que ainda dá para pagar: o que falta, menos o que já está em confirmação. */
  const limit = Math.max(0, Math.min(due, payment.available))
  const cents = split && typed?.due === limit ? typed.cents : limit
  const valid = cents > 0 && cents <= limit
  const pick = (value: number) => setTyped({ due: limit, cents: value })
  const divide = (n: number) => { setPeople(n); pick(Math.ceil(limit / n)) }
  const part = Math.min(mine, limit)
  const place = split ? 'nesta mesa' : 'neste pedido'
  /** A saída para quem está com o próprio pagamento em confirmação em outro aparelho (UI-07). */
  const elsewhere = linkable ? `use o código de vínculo daquele aparelho ou ${help}` : help

  const start = async (body: { kind: 'pix' } | ({ kind: 'card' } & TypedCard)) => {
    setSending(true)
    setError('')
    navigator.vibrate?.(30)
    const what = `${body.kind}:${cents}`
    if (sent.current.what !== what) sent.current = { what, key: crypto.randomUUID() }
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, cents, key: sent.current.key }), signal: AbortSignal.timeout(45_000),
      })
      if (!response.ok) throw new Error(`http ${response.status}`)
      const { result } = (await response.json()) as { result: string }
      // Houve resposta: a próxima tentativa é outra. 'waiting' pode ser o mesmo envio ainda em andamento.
      if (result !== 'waiting') sent.current = { what: '', key: '' }
      if (result === 'ok') { setAgain(false); setTyping(false) }
      else if (result === 'refused') {
        setError(body.kind === 'pix' ? `O Mercado Pago recusou o Pix. Pague de outro jeito ou ${help}.` : `O cartão foi recusado. Confira os dados, tente outro cartão ou ${help}.`)
      } else if (result === 'review') setError(`O cartão está em análise. Não pague de novo: esta tela avisa, ou ${help}.`)
      else if (result === 'unknown') setError(`Não sabemos se o pagamento passou. Antes de pagar de novo, confira no aplicativo do seu banco ou ${help}.`)
      else if (result === 'changed') setError('Esse valor não está mais disponível: a conta mudou ou outra pessoa está pagando parte dela. Confira e toque de novo.')
      else if (result === 'failed') setError(`Não deu para gerar o pagamento. Toque de novo ou ${help}.`)
      else if (ERRORS[result]) setError(NEEDS_HELP.includes(result) ? `${ERRORS[result]} ${help}.` : ERRORS[result])
      else { setAgain(false); setTyped(null) }
      // Cartão em análise ou pagamento sem resposta: o formulário some para não convidar a pagar de novo.
      if (result === 'review' || result === 'unknown' || result === 'changed') setTyping(false)
      setCopied(false)
      router.refresh()
      // O formulário do cartão só reabre o botão quando a promessa rejeita.
      if (body.kind === 'card' && result !== 'ok') throw new Refused()
    } catch (caught) {
      if (!(caught instanceof Refused)) {
        setError(body.kind === 'card' ? `Sem resposta. Antes de pagar de novo, confira no aplicativo do seu banco ou ${help}.` : 'Sem resposta. Toque de novo.')
      }
      if (body.kind === 'card') throw caught
    } finally {
      setSending(false)
    }
  }

  const copy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
    } catch {
      setError('Não deu para copiar. Toque e segure no código para copiar.')
    }
  }

  const pixCode = charge?.kind === 'pix' && charge.code ? charge : null
  // Cobrança da própria pessoa sem resultado: só a situação e com quem falar (UI-01 e UI-02).
  if (attempt && !(attempt.state === 'waiting_pix' && !attempt.manual && pixCode)) {
    const value = formatPrice(attempt.cents)
    const [title, text] = attempt.manual
      ? [`Pagamento sem confirmação, ${value}`, `Este pagamento precisa ser conferido por um responsável. Não pague de novo: ${help}.`]
      : attempt.state === 'in_review'
        ? [`${attempt.kind === 'card' ? 'Cartão' : 'Pix'} em análise, ${value}`, `Não pague de novo. Esta tela avisa quando o Mercado Pago confirmar. Em caso de dúvida, ${help}.`]
        : attempt.state === 'uncertain'
          ? [`Pagamento sem confirmação, ${value}`, `Não sabemos se o pagamento passou. Não pague de novo. Se o dinheiro saiu da sua conta, ${help}.`]
          : attempt.state === 'creating'
            ? [`Enviando o pagamento, ${value}`, 'Fique nesta tela e não pague de novo.']
            : [`Pix de ${value}, aguardando confirmação`, `O código não está disponível aqui. Se você já pagou, esta tela avisa. Se não pagou, ${manager} para cancelar este Pix.`]
    return (
      <div className="space-y-3 rounded-control bg-brand-soft p-4">
        <p className="font-bold">{title}</p>
        <p role="status">{text}</p>
      </div>
    )
  }
  if (attempt && again) {
    return (
      <div className="space-y-3 rounded-control bg-brand-soft p-4">
        <p className="font-bold">Pix de {formatPrice(attempt.cents)}</p>
        <p role="status">Voltar não cancela o Pix. Para pagar de outro jeito, {manager} para cancelar este Pix. Até a confirmação, Pix e cartão ficam indisponíveis aqui. Se pedir o cancelamento, não pague o código antigo.</p>
        <Button type="button" onClick={() => setAgain(false)}>Ver o Pix</Button>
      </div>
    )
  }
  if (charge?.kind === 'card' && !again) {
    return (
      <div className="space-y-3 rounded-control bg-brand-soft p-4">
        <p className="font-bold">Cartão em análise, {formatPrice(charge.cents)}</p>
        <p role="status">Não pague de novo. Esta tela avisa quando o Mercado Pago confirmar.</p>
        <BackArrow onClick={() => { setAgain(true); setError('') }} />
      </div>
    )
  }
  if (charge?.kind === 'pix' && !again) {
    return (
      <div className="space-y-3 rounded-control bg-brand-soft p-4">
        <p className="font-bold">Pix de {formatPrice(charge.cents)}</p>
        {charge.code ? (
          <PixCountdown key={payment.pixExpiresAt} expiresAt={payment.pixExpiresAt}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={charge.qr} alt="QR Code do Pix" className="mx-auto aspect-square w-full max-w-64 rounded-control bg-white" />
            <Button type="button" onClick={() => void copy(charge.code!)}>{copied ? 'Código copiado' : 'Copiar código Pix'}</Button>
            <p className="max-h-24 overflow-y-auto break-all select-all text-base" data-testid="pix-code">{charge.code}</p>
            <p>Neste celular, copie o código e cole no aplicativo do seu banco, em Pix copia e cola. De outro celular, leia o QR Code. Esta tela avisa quando o pagamento cair.</p>
          </PixCountdown>
        ) : (
          <p role="status">O Pix foi gerado, mas o código não chegou até aqui. Se você já pagou, esta tela avisa. Se não, {help}.</p>
        )}
        {attempt && <p className="text-base">Voltar não cancela o Pix. Para pagar de outro jeito, {manager} para cancelar.</p>}
        {error && <Notice message={error} />}
        <BackArrow onClick={() => { setAgain(true); setError('') }} />
      </div>
    )
  }
  if (typing && publicKey) {
    return (
      <div className="space-y-3">
        <BackArrow onClick={() => { setTyping(false); setError('') }} />
        <p className="font-semibold">Pagar {formatPrice(cents)} no cartão{cardType === 'debit_card' ? ' de débito' : cardType === 'credit_card' ? ' de crédito' : ''}</p>
        <CardForm cardType={cardType} key={cents} publicKey={publicKey} cents={cents} onPay={(card) => start({ kind: 'card', ...card })} />
        {error && <Notice message={error} />}
      </div>
    )
  }
  if (limit === 0 && otherPayment) {
    return (
      <div className="space-y-3">
        <Notice message={`Há um pagamento em confirmação ${place}, e não sobra valor para pagar agora. Se for seu, não pague de novo. Para conferir, ${elsewhere}.`} />
        {linkable && <EnterCode />}
      </div>
    )
  }
  return (
    <div className="space-y-3">
      {ended && !error && <Notice message={ENDED[ended.state]} />}
      {otherPayment && <Notice message={`Há outro pagamento em confirmação ${place}. É seu, feito em outro celular ou navegador? Então não pague de novo: ${elsewhere}.`} />}
      {otherPayment && linkable && <EnterCode />}
      {split ? (
        <>
          <label className="block space-y-1">
            <span className="font-semibold">Valor a pagar</span>
            <input
              inputMode="numeric" value={formatPrice(cents)} onFocus={(event) => event.target.select()}
              onChange={(event) => { setPeople(1); pick(Number(event.target.value.replace(/\D/g, '').slice(0, 8))) }}
              className="min-h-16 w-full rounded-control border border-field bg-white px-4 text-center text-3xl font-bold"
            />
          </label>
          {cents > limit && <Notice message={`O máximo é ${formatPrice(limit)}.`} />}
          {people === 1 ? (
            <Button type="button" variant="secondary" onClick={() => divide(2)}>Dividir a conta</Button>
          ) : (
            <div role="group" aria-label="Dividir a conta" className="space-y-2 rounded-control bg-brand-soft p-3">
              <div className="flex items-center justify-between gap-3">
                <Button type="button" variant="secondary" className="w-16! text-2xl!" aria-label="Menos uma pessoa" onClick={() => divide(people - 1)}>−</Button>
                <p role="status" className="text-center font-bold">{people} pessoas<span className="block font-normal">{formatPrice(Math.ceil(limit / people))} cada</span></p>
                <Button type="button" variant="secondary" className="w-16! text-2xl!" aria-label="Mais uma pessoa" disabled={people >= 20} onClick={() => divide(people + 1)}>+</Button>
              </div>
              <p className="text-base text-muted">Cada pessoa abre a conta no próprio celular, pelo QR da mesa, e paga a parte dela.</p>
            </div>
          )}
          {part > 0 && part < limit && <Button type="button" variant="secondary" onClick={() => { setPeople(1); pick(part) }}>Só a minha parte, {formatPrice(part)}</Button>}
        </>
      ) : <p className="font-semibold">Pagar {formatPrice(cents)} com:</p>}
      <div role="group" aria-label="Como pagar" className="grid grid-cols-2 gap-2">
        {pix && <Button type="button" disabled={sending || !valid} onClick={() => void start({ kind: 'pix' })}>{sending ? 'Gerando…' : 'Pix'}</Button>}
        {publicKey && <Button type="button" disabled={sending || !valid} onClick={() => { setError(''); setTyping(true) }}>Cartão</Button>}
        {onMachine && <Button type="button" variant="secondary" disabled={!valid} onClick={() => onMachine(cents)}>Maquininha</Button>}
        {onCash && <Button type="button" variant="secondary" disabled={!valid} onClick={() => onCash(cents)}>Dinheiro</Button>}
      </div>
      {onMachine && <p className="text-base text-muted">Maquininha e dinheiro chamam o garçom.</p>}
      {error && <Notice message={error} />}
    </div>
  )
}
