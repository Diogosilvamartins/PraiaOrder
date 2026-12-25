import { Icon } from './icons'

/** Interruptor: uma opção que liga e desliga com um toque, com o estado escrito. */
export function Toggle({ label, name, on, onChange }: { label: string; name?: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className={`flex min-h-14 cursor-pointer items-center gap-2 rounded-control border px-3 py-2 text-base transition active:scale-[0.99] has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand-deep ${on ? 'border-brand bg-brand-soft' : 'border-field bg-white'}`}>
      <input type="checkbox" role="switch" name={name} className="sr-only" checked={on} onChange={(event) => onChange(event.target.checked)} />
      <Icon name={on ? 'check' : 'close'} className="size-5 text-brand" />
      <span>{label}</span>
      <strong aria-hidden="true" className="ml-auto">{on ? 'Ligado' : 'Desligado'}</strong>
    </label>
  )
}
