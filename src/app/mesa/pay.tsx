'use client'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { Button, Notice } from '@/components/ui'
import type { CustomerTab } from '@/features/customer/session'
import { formatPrice } from '@/features/money'
import { CardForm, type TypedCard } from './card-form'

const PARTS = [[1, 'Tudo'], [2, 'Metade'], [3, 'Um terço']] as const
const WITH_MINE = [[0, 'Minha parte'], [2, 'Metade'], [1, 'Tudo']] as const
const ERRORS: Record<string, string> = {
  invalid: 'Recarregue a página e tente de novo.',
  waiting: 'Outra pessoa daqui está pagando agora. Espere um pouco ou',
  too_many: 'Muitas tentativas seguidas. Se precisar,',
  off: 'O pagamento pelo celular está desligado. Por favor,',
}
const NEEDS_HELP = ['waiting', 'too_many', 'off']
class Refused extends Error {}

/**
 * Pix por QR Code ou copia e cola, e cartão digitado aqui mesmo; na mesa, também maquininha (`onMachine`).
 * A confirmação chega sozinha pela consulta periódica da página.
 */
export function Pay({ due, mine = 0, charge, pix, publicKey, onMachine, url: endpoint = '/mesa/pagar', split = true, help = 'chame o garçom' }: {
  due: number; /** A conta do Mercado Pago está conectada. */ pix: boolean; publicKey: string | null; onMachine?: () => void; /** A parte desta pessoa, quando há mais gente na conta. */ mine?: number; charge: CustomerTab['charge']; url?: string; /** Na mesa dá para pagar só uma parte. */ split?: boolean; /** Com quem falar quando não dá certo. */ help?: string
}) {
  const router = useRouter()
  const [picked, setParts] = useState<number>()
  const options = mine > 0 && mine < due ? WITH_MINE : PARTS
  const parts = picked !== undefined && options.some(([value]) => value === picked) ? picked : options[0][0]
  const [again, setAgain] = useState(false)
  const [sending, setSending] = useState(false)
  const [card, setCard] = useState<'closed' | 'choose' | 'typing'>('closed')
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')

  const cents = parts === 0 ? mine : Math.ceil(due / parts)

  const start = async (body: { kind: 'pix' } | ({ kind: 'card'; cents: number } & TypedCard)) => {
    setSending(true)
    setError('')
    navigator.vibrate?.(30)
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, parts }), signal: AbortSignal.timeout(45_000),
      })
      if (!response.ok) throw new Error(`http ${response.status}`)
      const { result } = (await response.json()) as { result: string }
      if (result === 'ok') { setAgain(false); setCard('closed') }
      else if (result === 'refused') {
        setError(body.kind === 'pix' ? `O Mercado Pago recusou o Pix. Pague de outro jeito ou ${help}.` : `O cartão foi recusado. Confira os dados, tente outro cartão ou ${help}.`)
      } else if (result === 'review') setError(`O cartão está em análise. Não pague de novo: esta tela avisa, ou ${help}.`)
      else if (result === 'unknown') setError(`Não sabemos se o cartão passou. Antes de pagar de novo, confira no aplicativo do seu banco ou ${help}.`)
      else if (result === 'changed') setError('O valor da conta mudou. Confira e toque de novo.')
      else if (result === 'failed') setError(`Não deu para gerar o pagamento. Toque de novo ou ${help}.`)
      else if (ERRORS[result]) setError(NEEDS_HELP.includes(result) ? `${ERRORS[result]} ${help}.` : ERRORS[result])
      else { setAgain(false); setParts(undefined) }
      // Cartão em análise ou sem resposta: o formulário some para não convidar a pagar de novo.
      if (result === 'review' || result === 'unknown' || result === 'changed') setCard('closed')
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
        <Button type="button" variant="secondary" onClick={() => { setAgain(true); setError('') }}>Pagar de outro jeito</Button>
      </div>
    )
  }
  if (charge?.kind === 'pix' && !again) {
    return (
      <div className="space-y-3 rounded-control bg-brand-soft p-4">
        <p className="font-bold">Pix de {formatPrice(charge.cents)}</p>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={charge.qr} alt="QR Code do Pix" className="mx-auto aspect-square w-full max-w-64 rounded-control bg-white" />
        <Button type="button" onClick={() => void copy(charge.code)}>{copied ? 'Código copiado' : 'Copiar código Pix'}</Button>
        <p className="max-h-24 overflow-y-auto break-all select-all text-base" data-testid="pix-code">{charge.code}</p>
        <p>Neste celular, copie o código e cole no aplicativo do seu banco, em Pix copia e cola. De outro celular, leia o QR Code. Vale por 30 minutos, e esta tela avisa quando o pagamento cair.</p>
        {error && <Notice message={error} />}
        <Button type="button" variant="secondary" onClick={() => { setAgain(true); setError('') }}>Pagar de outro jeito</Button>
      </div>
    )
  }
  return (
    <div className="space-y-3">
      {split && <div role="group" aria-label="Quanto pagar" className="grid grid-cols-3 gap-2">
        {options.map(([value, label]) => (
          <Button key={value} type="button" className="px-1!" variant={parts === value ? 'primary' : 'secondary'} aria-pressed={parts === value} onClick={() => setParts(value)}>{label}</Button>
        ))}
      </div>}
      <p className="font-semibold">Pagar {formatPrice(cents)} com:</p>
      {card === 'closed' && (
        <div className="grid grid-cols-2 gap-2">
          {pix && <Button type="button" onClick={() => void start({ kind: 'pix' })} disabled={sending}>{sending ? 'Gerando…' : 'Pix'}</Button>}
          {(onMachine || publicKey) && (
            <Button type="button" onClick={() => { setError(''); setCard(onMachine && publicKey ? 'choose' : publicKey ? 'typing' : 'closed'); if (!publicKey) onMachine?.() }}>Cartão</Button>
          )}
        </div>
      )}
      {card === 'choose' && (
        <div role="group" aria-label="Cartão" className="grid gap-2">
          <Button type="button" onClick={() => setCard('typing')}>Digitar o cartão aqui</Button>
          <Button type="button" variant="secondary" onClick={() => { setCard('closed'); onMachine?.() }}>Maquininha, chamar o garçom</Button>
        </div>
      )}
      {card === 'typing' && publicKey && (
        <CardForm key={cents} publicKey={publicKey} cents={cents} onPay={(typed) => start({ kind: 'card', cents, ...typed })} />
      )}
      {card !== 'closed' && <button type="button" className="min-h-12 font-bold text-brand underline" onClick={() => setCard('closed')}>Voltar</button>}
      {error && <Notice message={error} />}
    </div>
  )
}
