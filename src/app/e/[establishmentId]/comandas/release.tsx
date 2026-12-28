'use client'
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Button, Field } from '@/components/ui'
import { formatPrice } from '@/features/money'
import type { MoneyResult } from '@/features/online-payment/resolve'
import { useMoney } from '../pagamentos/use-money'

const FAILURES: Partial<Record<MoneyResult['result'], string>> = {
  forbidden: 'Você não pode fazer isso.',
  stale: 'A comanda mudou antes da sua ação. Confira os valores.',
  bad: 'Escreva de 10 a 500 caracteres em cada campo preenchido, sem número de cartão ou documento.',
}

/** Só aparece quando o banco aceita: não há o que receber além do saldo por estorno e do que está em pagamento online sem resultado. */
export function Release({ establishmentId, tabId, spot, cents, verifying }: {
  establishmentId: string; tabId: string; spot: string; cents: number; /** Há pagamento online sem resultado. */ verifying: boolean
}) {
  return (
    <DebtDialog establishmentId={establishmentId} body={{ kind: 'release-tab', id: tabId }} trigger="Liberar com pendência"
      title={`Liberar ${spot} com pendência?`} confirm="Liberar mesa" failure="Não deu para liberar.">
      A mesa fica livre e a comanda é encerrada sem estar paga. {formatPrice(cents)} ficam como pendência{verifying ? ' até o pagamento online ter resultado' : ''}.
    </DebtDialog>
  )
}

/** Encerra sem receber: o que falta vira pendência, com justificativa e referência da evidência opcional. */
export function DebtDialog({ establishmentId, body, trigger, title, confirm, failure, children }: {
  establishmentId: string; body: { kind: 'release-tab' | 'deliver-with-debt'; id: string }; trigger: string; title: string; confirm: string
  /** O que dizer quando a recusa não tem texto próprio. */ failure: string
  /** O que a pessoa precisa saber antes. */ children: ReactNode
}) {
  const { send, sending, busy } = useMoney(establishmentId)
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const [reason, setReason] = useState('')
  const [evidence, setEvidence] = useState('')
  const [error, setError] = useState('')

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    const answer = await send({ ...body, reason, evidence })
    if (!answer) return setError('Sem resposta. Confira os valores antes de tentar de novo.')
    if (answer.result !== 'ok') return setError(FAILURES[answer.result] ?? failure)
    dialog.current?.close()
  }

  return (
    <>
      <Button type="button" variant="secondary" className="w-full" aria-haspopup="dialog" onClick={() => { setError(''); dialog.current!.showModal() }}>
        {trigger}
      </Button>
      <dialog ref={dialog} className="sheet" aria-labelledby={heading} onCancel={(event) => { if (sending) event.preventDefault() }}
        onClick={(event) => { if (!sending && event.target === dialog.current) dialog.current.close() }}>
        <form className="pb-safe space-y-4 p-5 text-left" onSubmit={(event) => void submit(event)}>
          <h2 id={heading} className="text-2xl font-bold">{title}</h2>
          <p className="rounded-control bg-warn-soft p-3 font-semibold text-warn">{children}</p>
          <Field label="Justificativa" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={10} maxLength={500} autoComplete="off" />
          <Field label="Referência da evidência (opcional)" value={evidence} onChange={(e) => setEvidence(e.target.value)} maxLength={500} autoComplete="off" />
          <p className="text-base text-muted">Ficam registradas com o seu nome. Não digite número de cartão nem documento.</p>
          {error && <p role="alert" className="text-base font-semibold text-price">{error}</p>}
          <div className="grid grid-cols-2 gap-2">
            <Button type="button" variant="secondary" disabled={sending} onClick={() => dialog.current!.close()}>Voltar</Button>
            <Button type="submit" variant="danger" disabled={busy}>{sending ? 'Enviando…' : confirm}</Button>
          </div>
        </form>
      </dialog>
    </>
  )
}
