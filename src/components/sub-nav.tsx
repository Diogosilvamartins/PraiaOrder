import Link from 'next/link'

export type SubItem = { href: string; label: string; current: boolean; count?: number }

/** Abas dentro de uma tela. São links: cada aba tem endereço próprio e o voltar do celular funciona. */
export function SubNav({ label, items }: { label: string; items: SubItem[] }) {
  return (
    <nav aria-label={label} className="flex flex-wrap gap-2 print:hidden">
      {items.map((item) => (
        <Link
          key={item.href} href={item.href} aria-current={item.current ? 'page' : undefined}
          className={`inline-flex min-h-12 items-center gap-2 rounded-full border px-5 font-bold max-sm:px-3.5 max-sm:text-base transition active:scale-[0.98] ${item.current ? 'border-brand bg-brand text-white' : 'border-field bg-white hover:bg-brand-soft'}`}
        >
          {item.label}
          {!!item.count && <span className={`rounded-full px-2 text-base ${item.current ? 'bg-white text-ink' : 'bg-brand text-white'}`}>{item.count}</span>}
        </Link>
      ))}
    </nav>
  )
}
