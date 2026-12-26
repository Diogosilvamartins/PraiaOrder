'use client'
import { usePathname, useSearchParams } from 'next/navigation'
import { useEffect, useId, useRef, type FormEvent, type ReactNode } from 'react'
import { MESSAGES } from '@/features/messages'
import { Icon, type IconName } from './icons'
import { useRemembered } from './remembered'
import { buttonClass, Notice, type Variant } from './ui'

/**
 * Gaveta sobre a tela. Fecha ao enviar (a não ser com `keepOpen`) e pergunta antes de jogar fora o
 * que foi digitado. O conteúdo só existe aberto.
 */
export function Sheet({ trigger, label, title, icon, variant = 'secondary', keepOpen, full, look, children }: {
  trigger: ReactNode; /** Troca a cara de botão, para um cartão inteiro abrir a gaveta. */ look?: string; /** Nome do botão para leitor de tela, quando ele é só um ícone. */ label?: string; title: string; icon?: IconName; variant?: Variant; keepOpen?: boolean; full?: boolean; children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const dirty = useRef(false)
  const [open, setOpen] = useRemembered(`gaveta:${usePathname()}:${title}`, false)
  const heading = useId()
  // A resposta do servidor aparece na própria gaveta; o aviso da página fica atrás dela.
  const code = useSearchParams().get('m')

  useEffect(() => {
    if (!open) return
    dialog.current!.showModal()
    const warn = (event: BeforeUnloadEvent) => { if (dirty.current) event.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [open])

  const close = () => {
    if (dirty.current && !window.confirm('Descartar o que você digitou?')) return
    dialog.current!.close()
  }
  const submitted = (event: FormEvent) => {
    if (event.isDefaultPrevented()) return
    dirty.current = false
    // Depois do envio começar, para o formulário não sumir antes da hora.
    if (!keepOpen) setTimeout(() => dialog.current?.close())
  }

  return (
    <>
      <button type="button" className={look ?? `${buttonClass(variant)} ${full ? '' : 'w-auto!'}`} aria-label={label} title={label} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {icon && <Icon name={icon} className="size-5" />}{trigger}
      </button>
      {open && (
        <dialog
          ref={dialog} className="sheet" aria-labelledby={heading}
          onClose={() => { dirty.current = false; setOpen(false) }}
          onCancel={(event) => { event.preventDefault(); close() }}
          onClick={(event) => { if (event.target === dialog.current) close() }}
        >
          <div className="pb-safe text-left" onInput={() => { dirty.current = true }} onSubmit={submitted}>
            <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-line bg-canvas px-5 py-3">
              <h2 id={heading} className="text-2xl font-bold">{title}</h2>
              <button type="button" aria-label="Fechar" className="rounded-control p-3 hover:bg-brand-soft" onClick={close}><Icon name="close" /></button>
            </div>
            <div className="space-y-5 p-5">
              {keepOpen && code && <Notice message={MESSAGES[code]} good={code === 'ok'} />}
              {children}
            </div>
          </div>
        </dialog>
      )}
    </>
  )
}
