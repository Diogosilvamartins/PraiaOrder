'use client'
import { useEffect, useState, type ComponentProps } from 'react'

/** Avisa antes de sair da página com o formulário alterado e não salvo. */
export function DirtyForm({ children, ...props }: ComponentProps<'form'>) {
  const [dirty, setDirty] = useState(false)
  useEffect(() => {
    if (!dirty) return
    const unload = (event: BeforeUnloadEvent) => event.preventDefault()
    // A navegação interna não dispara `beforeunload`, então o clique no link é interceptado.
    const click = (event: MouseEvent) => {
      if ((event.target as Element).closest('a[href]') && !window.confirm('Sair sem salvar as alterações?')) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('beforeunload', unload)
    document.addEventListener('click', click, true)
    return () => { window.removeEventListener('beforeunload', unload); document.removeEventListener('click', click, true) }
  }, [dirty])
  return (
    <form {...props} onInput={() => setDirty(true)} onSubmit={() => setDirty(false)}>
      {children}
      {dirty && <p className="font-semibold text-warn">Alterações ainda não salvas.</p>}
    </form>
  )
}
