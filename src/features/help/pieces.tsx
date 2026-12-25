import type { ReactNode } from 'react'
import { Icon, type IconName } from '@/components/icons'

// Peças das cenas: simulações leves das telas, sem imagem nem vídeo. `at` é quando a peça aparece, em segundos.
type Timed = { at?: number; children?: ReactNode }
const from = (at = 0) => ({ animationDelay: `${at}s` })

export function Appear({ at, className = '', children }: Timed & { className?: string }) {
  return <div className={`scene-in ${className}`} style={from(at)}>{children}</div>
}

export function Screen({ title, icon, children }: { title: string; icon: IconName; children: ReactNode }) {
  return (
    <div className="w-full max-w-md overflow-hidden rounded-card border border-line bg-card shadow-raised">
      <p className="flex items-center gap-2 bg-brand-deep px-4 py-2 text-base font-bold text-white"><Icon name={icon} className="size-5" />{title}</p>
      <div className="space-y-2 p-3">{children}</div>
    </div>
  )
}

export function Phone({ children }: { children: ReactNode }) {
  return (
    <div className="w-44 overflow-hidden rounded-[1.75rem] border-4 border-ink bg-card shadow-raised">
      <div className="mx-auto mt-1.5 h-1 w-12 rounded-full bg-field" />
      <div className="flex min-h-32 flex-col justify-center gap-2 p-3">{children}</div>
    </div>
  )
}

export function Row({ icon, label, value, at, strong }: { icon: IconName; label: string; value?: ReactNode; at?: number; strong?: boolean }) {
  return (
    <Appear at={at} className={`flex items-center gap-2 rounded-control border px-3 py-2 text-base ${strong ? 'border-brand bg-brand-soft' : 'border-line bg-white'}`}>
      <Icon name={icon} className="size-5 text-brand" />
      <span>{label}</span>
      {value !== undefined && <strong className="ml-auto text-right">{value}</strong>}
    </Appear>
  )
}

/** Botão sendo tocado: aparece e pulsa. */
export function Tap({ at, icon, soft, children }: Timed & { icon?: IconName; soft?: boolean }) {
  return (
    <Appear at={at} className="relative w-fit">
      <span className="scene-pulse absolute inset-0 rounded-control bg-brand" style={from((at ?? 0) + 0.5)} />
      <span className={`relative flex items-center gap-2 rounded-control px-4 py-2 text-base font-bold ${soft ? 'border border-field bg-white' : 'bg-brand text-white'}`}>
        {icon && <Icon name={icon} className="size-5" />}{children}
      </span>
    </Appear>
  )
}

/** Texto sendo digitado. */
export function Typing({ at, children }: Timed) {
  return <span className="scene-typing inline-block whitespace-nowrap" style={from(at)}>{children}</span>
}

const TONES = { neutral: 'bg-brand-soft text-brand-deep', good: 'bg-good-soft text-good', warn: 'bg-warn-soft text-warn' }
export function Pill({ at, tone = 'neutral', children }: Timed & { tone?: keyof typeof TONES }) {
  return <Appear at={at} className={`w-fit rounded-full px-3 py-1 text-base font-bold ${TONES[tone]}`}>{children}</Appear>
}

export function Then({ at }: { at?: number }) {
  return <Appear at={at} className="text-muted"><Icon name="forward" /></Appear>
}

export function Alert({ at, title, children }: Timed & { title: string }) {
  return (
    <Appear at={at} className="rounded-control border-2 border-warn bg-white p-3 text-base">
      <p className="flex items-center gap-2 font-bold"><Icon name="bell" className="size-5 text-warn" />{title}</p>
      {children && <p className="text-muted">{children}</p>}
    </Appear>
  )
}

export const Stage = ({ children }: { children: ReactNode }) => <div className="flex flex-wrap items-center justify-center gap-4">{children}</div>
