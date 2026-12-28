'use client'
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Button, Field, type Variant } from './ui'
import { useAct } from './use-act'

/** As recusas destas ações têm causa própria: limite de dia e caixa, ou justificativa que não serve. */
const ERRORS = {
  forbidden: 'Você não pode fazer isso agora. Chame o dono.',
  bad: 'Escreva de 10 a 500 caracteres, sem número de cartão ou documento.',
}

/**
 * Ação que só dono ou gerente autoriza: o toque abre a confirmação, e nada é enviado sem a justificativa.
 * Quem decide se pode é o banco.
 */
export function ReasonButton({ establishmentId, body, question, warning, variant = 'danger', className, label, onResult, children }: {
  establishmentId: string; body: Record<string, string | boolean>; question: string; /** O que a pessoa precisa saber antes. */ warning?: string
  variant?: Variant; className?: string; /** Nome do botão para leitor de tela. */ label?: string; children: ReactNode
  /** O que o servidor respondeu, para quem precisa mostrar depois que a confirmação fecha. */ onResult?: (result: string) => void
}) {
  const { send, sending, busy, error } = useAct(establishmentId, ERRORS)
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  useEffect(() => { if (open) dialog.current!.showModal() }, [open])

  const confirm = async (event: FormEvent) => {
    event.preventDefault()
    const result = await send({ ...body, reason })
    if (result) onResult?.(result)
    // Outra pessoa fez antes: a tela já se atualiza.
    if (result === 'ok' || result === 'closed' || result === 'stale') dialog.current?.close()
  }

  return (
    <>
      <Button type="button" variant={variant} className={className} aria-label={label} aria-haspopup="dialog" disabled={busy} onClick={() => setOpen(true)}>
        {children}
      </Button>
      {open && (
        <dialog
          ref={dialog} className="sheet" aria-labelledby={heading}
          // Dentro da gaveta do pedido, fechar esta não pode fechar a de baixo.
          onClose={(event) => { event.stopPropagation(); setOpen(false); setReason('') }}
          onCancel={(event) => event.stopPropagation()}
          onClick={(event) => { event.stopPropagation(); if (event.target === dialog.current) dialog.current.close() }}
        >
          <form className="pb-safe space-y-4 p-5 text-left" onSubmit={(event) => void confirm(event)}>
            <h2 id={heading} className="text-2xl font-bold">{question}</h2>
            {warning && <p className="rounded-control bg-warn-soft p-3 font-semibold text-warn">{warning}</p>}
            <Field label="Justificativa" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={10} maxLength={500} autoComplete="off" />
            <p className="text-base text-muted">Fica registrada com o seu nome. Não digite número de cartão nem documento.</p>
            {error && <p role="alert" className="text-base font-semibold text-price">{error}</p>}
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant="secondary" onClick={() => dialog.current!.close()}>Voltar</Button>
              <Button type="submit" variant="danger" disabled={busy}>{sending ? 'Enviando…' : 'Confirmar'}</Button>
            </div>
          </form>
        </dialog>
      )}
    </>
  )
}
