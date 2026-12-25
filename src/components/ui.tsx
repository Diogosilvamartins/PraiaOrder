import type { ComponentProps, ReactNode } from 'react'

// As cores vêm de variáveis: preto e branco para o cliente, azul dentro do painel (globals.css).
const control = 'min-h-12 w-full rounded-lg border-2 border-(--line) px-3 focus-visible:outline-4 focus-visible:outline-blue-700'

export function Field({ label, ...props }: ComponentProps<'input'> & { label: string }) {
  return <label className="block font-semibold">{label}<input className={`${control} mt-1 font-normal`} {...props} /></label>
}
export function Select({ label, children, ...props }: ComponentProps<'select'> & { label: string }) {
  return <label className="block font-semibold">{label}<select className={`${control} mt-1 bg-white font-normal`} {...props}>{children}</select></label>
}
export function Button({ variant = 'primary', ...props }: ComponentProps<'button'> & { variant?: 'primary' | 'secondary' }) {
  const look = variant === 'primary' ? 'border-(--brand)! bg-(--brand) text-white' : 'bg-white text-black'
  return <button className={`${control} ${look} font-bold`} {...props} />
}
export function Page({ title, children }: { title: string; children: ReactNode }) {
  return <main className="mx-auto max-w-md space-y-6 p-4"><h1 className="text-2xl font-bold">{title}</h1>{children}</main>
}
export function Notice({ message }: { message?: string }) {
  return message ? <p role="status" className="rounded-lg border-2 border-black bg-yellow-200 p-3 font-semibold">{message}</p> : null
}
