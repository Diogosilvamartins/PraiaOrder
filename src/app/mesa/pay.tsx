'use client'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { Icon } from '@/components/icons'
import { Button, Notice } from '@/components/ui'
import type { CustomerTab } from '@/features/customer/session'
import { formatPrice } from '@/features/money'
import { CardForm, type TypedCard } from './card-form'

const ERRORS: Record<string, string> = {
  invalid: 'Recarregue a página e tente de novo.',
  waiting: 'Outra pessoa daqui está pagando agora. Espere um pouco ou',
  too_many: 'Muitas tentativas seguidas. Se precisar,',
  off: 'O pagamento pelo celular está desligado. Por favor,',
}
const NEEDS_HELP = ['waiting', 'too_many', 'off']
class Refused extends Error {}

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
export function Pay({ due, mine = 0, charge, pix, publicKey, onMachine, onCash, url: endpoint = '/mesa/pagar', split = true, help = 'chame o garçom' }: {
  due: number
  /** A parte desta pessoa, quando há mais gente na conta. */ mine?: number
  charge: CustomerTab['charge']
  /** A conta do Mercado Pago está conectada. */ pix: boolean
  publicKey: string | null
  onMachine?: (cents: number) => void
  onCash?: (cents: number) => void
  url?: string
  /** Na mesa dá para pagar qualquer parte e dividir com outras pessoas. */ split?: boolean
  /** Com quem falar quando não dá certo. */ help?: string
}) {
  const router = useRouter()
  // O que a pessoa digitou vale enquanto o que falta for o mesmo; senão o campo volta ao total.
  const [typed, setTyped] = useState<{ due: number; cents: number } | null>(null)
  const [people, setPeople] = useState(1)
  const [again, setAgain] = useState(false)
  const [sending, setSending] = useState(false)
  const [typing, setTyping] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')

  const cents = split && typed?.due === due ? typed.cents : due
  const valid = cents > 0 && cents <= due
  const pick = (value: number) => setTyped({ due, cents: value })
  const divide = (n: number) => { setPeople(n); pick(Math.ceil(due / n)) }

  const start = async (body: { kind: 'pix' } | ({ kind: 'card' } & TypedCard)) => {
    setSending(true)
    setError('')
    navigator.vibrate?.(30)
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, cents }), signal: AbortSignal.timeout(45_000),
      })
      if (!response.ok) throw new Error(`http ${response.status}`)
      const { result } = (await response.json()) as { result: string }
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
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={charge.qr} alt="QR Code do Pix" className="mx-auto aspect-square w-full max-w-64 rounded-control bg-white" />
            <Button type="button" onClick={() => void copy(charge.code!)}>{copied ? 'Código copiado' : 'Copiar código Pix'}</Button>
            <p className="max-h-24 overflow-y-auto break-all select-all text-base" data-testid="pix-code">{charge.code}</p>
            <p>Neste celular, copie o código e cole no aplicativo do seu banco, em Pix copia e cola. De outro celular, leia o QR Code. Vale por 30 minutos, e esta tela avisa quando o pagamento cair.</p>
          </>
        ) : (
          <p role="status">O Pix foi gerado, mas o código não chegou até aqui. Se você já pagou, esta tela avisa. Se não, {help}.</p>
        )}
        {error && <Notice message={error} />}
        <BackArrow onClick={() => { setAgain(true); setError('') }} />
      </div>
    )
  }
  if (typing && publicKey) {
    return (
      <div className="space-y-3">
        <BackArrow onClick={() => { setTyping(false); setError('') }} />
        <p className="font-semibold">Pagar {formatPrice(cents)} no cartão</p>
        <CardForm key={cents} publicKey={publicKey} cents={cents} onPay={(card) => start({ kind: 'card', ...card })} />
        {error && <Notice message={error} />}
      </div>
    )
  }
  return (
    <div className="space-y-3">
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
          {cents > due && <Notice message={`O máximo é ${formatPrice(due)}.`} />}
          {people === 1 ? (
            <Button type="button" variant="secondary" onClick={() => divide(2)}>Dividir a conta</Button>
          ) : (
            <div role="group" aria-label="Dividir a conta" className="space-y-2 rounded-control bg-brand-soft p-3">
              <div className="flex items-center justify-between gap-3">
                <Button type="button" variant="secondary" className="w-16! text-2xl!" aria-label="Menos uma pessoa" onClick={() => divide(people - 1)}>−</Button>
                <p role="status" className="text-center font-bold">{people} pessoas<span className="block font-normal">{formatPrice(Math.ceil(due / people))} cada</span></p>
                <Button type="button" variant="secondary" className="w-16! text-2xl!" aria-label="Mais uma pessoa" disabled={people >= 20} onClick={() => divide(people + 1)}>+</Button>
              </div>
              <p className="text-base text-muted">Cada pessoa abre a conta no próprio celular, pelo QR da mesa, e paga a parte dela.</p>
            </div>
          )}
          {mine > 0 && mine < due && <Button type="button" variant="secondary" onClick={() => { setPeople(1); pick(mine) }}>Só a minha parte, {formatPrice(mine)}</Button>}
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
