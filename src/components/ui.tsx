'use client'
import { useId, useState, type ComponentProps, type ReactNode, type SyntheticEvent } from 'react'
import { useFormStatus } from 'react-dom'

const control = 'min-h-12 w-full rounded-control px-4 transition duration-150'
const field = `${control} border border-field bg-white aria-invalid:border-2 aria-invalid:border-price`

const LOOKS = {
  primary: 'bg-brand text-white shadow-card hover:bg-brand-deep',
  secondary: 'border border-field bg-white text-ink hover:bg-brand-soft',
  danger: 'border border-price bg-white text-price hover:bg-warn-soft',
  // As cores das situações da mesa: o botão tem a cor da situação para onde ele leva.
  good: 'bg-good text-white shadow-card hover:brightness-90',
  warn: 'bg-warn text-white shadow-card hover:brightness-90',
  bill: 'bg-price text-white shadow-card hover:brightness-90',
}
export type Variant = keyof typeof LOOKS
export const buttonClass = (variant: Variant = 'primary') =>
  `${control} inline-flex items-center justify-center gap-2 font-bold active:scale-[0.98] disabled:opacity-60 ${LOOKS[variant]}`

/** Dentro de um formulário, trava enquanto envia: não dá para mandar duas vezes. */
export function Button({ variant = 'primary', disabled, children, className = '', ...props }: ComponentProps<'button'> & { variant?: Variant }) {
  const { pending } = useFormStatus()
  const busy = pending && props.type !== 'button'
  return (
    <button className={`${buttonClass(variant)} ${className}`} disabled={disabled || busy} aria-busy={busy || undefined} {...props}>
      {busy && <span aria-hidden="true" className="size-5 animate-spin rounded-full border-2 border-current border-t-transparent" />}
      {children}
    </button>
  )
}

/** Link comum com cara de botão, para rotas que o Next não pode buscar antes do toque. */
export function LinkButton({ variant, ...props }: ComponentProps<'a'> & { variant?: Variant }) {
  return <a className={buttonClass(variant)} {...props} />
}

function complaint(input: HTMLInputElement) {
  const v = input.validity
  if (v.valueMissing) return 'Preencha este campo.'
  if (v.tooShort) return `Use ${input.minLength} caracteres ou mais.`
  if (v.patternMismatch) return input.title || 'Formato inválido.'
  if (v.rangeUnderflow || v.rangeOverflow) return `Use um número de ${input.min} a ${input.max}.`
  return input.validationMessage
}

/** Campo com o erro escrito embaixo, em vez do balão do navegador. */
export function Field({ label, ...props }: ComponentProps<'input'> & { label: string }) {
  const [error, setError] = useState('')
  const id = useId()
  const invalid = (event: SyntheticEvent<HTMLInputElement>) => {
    event.preventDefault()
    const input = event.currentTarget
    setError(complaint(input))
    if (input.form?.querySelector('input:invalid') === input) input.focus()
  }
  return (
    <div>
      <label className="block font-semibold">
        {label}
        <input className={`${field} mt-1.5 font-normal`} aria-invalid={error ? true : undefined} aria-describedby={error ? id : undefined} {...props} onInvalid={invalid} onInput={() => setError('')} />
      </label>
      {error && <p id={id} className="mt-1 text-base font-semibold text-price">{error}</p>}
    </div>
  )
}

export function Select({ label, children, ...props }: ComponentProps<'select'> & { label: string }) {
  return <label className="block font-semibold">{label}<select className={`${field} mt-1.5 font-normal`} {...props}>{children}</select></label>
}

export function TextArea({ label, ...props }: ComponentProps<'textarea'> & { label: string }) {
  return <label className="block font-semibold">{label}<textarea rows={3} className={`${field} mt-1.5 py-3 font-normal`} {...props} /></label>
}

export function Page({ title, children }: { title: string; children: ReactNode }) {
  return <main className="mx-auto max-w-md space-y-5 p-4"><h1 className="font-display text-3xl font-bold">{title}</h1>{children}</main>
}

const TONES = { neutral: 'bg-brand-soft text-brand-deep', good: 'bg-good-soft text-good', warn: 'bg-warn-soft text-warn', bad: 'border border-price text-price' }
export function Badge({ tone = 'neutral', children }: { tone?: keyof typeof TONES; children: ReactNode }) {
  return <span className={`inline-flex items-center rounded-full px-3 py-1 text-base font-bold whitespace-nowrap ${TONES[tone]}`}>{children}</span>
}

export function Notice({ message, good }: { message?: string; good?: boolean }) {
  if (!message) return null
  return <p role="status" className={`rounded-control border p-4 font-semibold ${good ? 'border-good bg-good-soft text-good' : 'border-warn bg-warn-soft text-warn'}`}>{message}</p>
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="card mx-auto max-w-xl space-y-3 py-10 text-center">
      <p className="font-display text-2xl font-bold">{title}</p>
      <div className="space-y-3 text-muted">{children}</div>
    </div>
  )
}

/** Ocupa o lugar do conteúdo com o mesmo formato, para a tela não pular. */
export function Skeleton({ cards = 6 }: { cards?: number }) {
  return (
    <div role="status" aria-label="Carregando" className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: cards }, (_, i) => <div key={i} className="card h-44 animate-pulse bg-line/40" />)}
    </div>
  )
}
