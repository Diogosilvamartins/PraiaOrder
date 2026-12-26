'use client'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { Button, LinkButton, Notice } from '@/components/ui'
import type { CustomerTab } from '@/features/customer/session'
import { formatPrice } from '@/features/money'

const PARTS = [[1, 'Tudo'], [2, 'Metade'], [3, 'Um terço']] as const
const WITH_MINE = [[0, 'Minha parte'], [2, 'Metade'], [1, 'Tudo']] as const
const ERRORS: Record<string, string> = {
  invalid: 'Recarregue a página e tente de novo.',
  waiting: 'Outra pessoa daqui está pagando agora. Espere um pouco ou',
  too_many: 'Muitas tentativas seguidas. Se precisar,',
  off: 'O pagamento pelo celular está desligado. Por favor,',
}
const NEEDS_HELP = ['waiting', 'too_many', 'off']

/** Pix por QR Code ou copia e cola aqui mesmo, ou cartão na página do Mercado Pago. A confirmação chega sozinha pela consulta periódica da página. */
export function Pay({ due, mine = 0, charge, url: endpoint = '/mesa/pagar', split = true, help = 'chame o garçom' }: {
  due: number; /** A parte desta pessoa, quando há mais gente na conta. */ mine?: number; charge: CustomerTab['charge']; url?: string; /** Na mesa dá para pagar só uma parte. */ split?: boolean; /** Com quem falar quando não dá certo. */ help?: string
}) {
  const router = useRouter()
  const [picked, setParts] = useState<number>()
  const options = mine > 0 && mine < due ? WITH_MINE : PARTS
  const parts = picked !== undefined && options.some(([value]) => value === picked) ? picked : options[0][0]
  const [again, setAgain] = useState(false)
  const [sending, setSending] = useState<'pix' | 'card' | null>(null)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')

  const start = async (kind: 'pix' | 'card') => {
    setSending(kind)
    setError('')
    navigator.vibrate?.(30)
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, parts }), signal: AbortSignal.timeout(20_000),
      })
      if (!response.ok) throw new Error(`http ${response.status}`)
      const { result, url } = (await response.json()) as { result: string; url?: string }
      if (result === 'ok' && url) return window.location.assign(url)
      if (result === 'failed') setError(`Não deu para gerar o pagamento. Toque de novo ou ${help}.`)
      else if (result === 'refused') {
        setError(kind === 'pix' ? `O Mercado Pago recusou o Pix. Pague com cartão ou ${help}.` : `O Mercado Pago recusou o cartão. Pague com Pix ou ${help}.`)
      } else if (ERRORS[result]) setError(NEEDS_HELP.includes(result) ? `${ERRORS[result]} ${help}.` : ERRORS[result])
      else { setAgain(false); setParts(undefined) }
      setCopied(false)
      router.refresh()
    } catch {
      setError('Sem resposta. Toque de novo.')
    } finally {
      setSending(null)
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
        <p className="font-bold">Cartão, {formatPrice(charge.cents)}</p>
        <p>Já pagou? Espere aqui: esta tela avisa quando o Mercado Pago confirmar. Não pague de novo.</p>
        <LinkButton href={charge.url}>Voltar ao cartão</LinkButton>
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
      <p className="font-semibold">Pagar {formatPrice(parts === 0 ? mine : Math.ceil(due / parts))} com:</p>
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" onClick={() => void start('pix')} disabled={sending !== null}>{sending === 'pix' ? 'Gerando…' : 'Pix'}</Button>
        <Button type="button" onClick={() => void start('card')} disabled={sending !== null}>{sending === 'card' ? 'Abrindo…' : 'Cartão'}</Button>
      </div>
      <p className="text-base text-muted">O cartão é pago na página segura do Mercado Pago, à vista. No débito, ele aceita Elo e o virtual da Caixa.</p>
      {error && <Notice message={error} />}
    </div>
  )
}
