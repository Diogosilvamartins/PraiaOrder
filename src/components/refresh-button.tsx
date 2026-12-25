'use client'
import { useRouter } from 'next/navigation'
import { useTransition } from 'react'
import { Button } from './ui'

/** Recarrega só os dados da página, sem perder o menu nem a rolagem. */
export function RefreshButton({ children }: { children: string }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  return (
    <Button type="button" variant="secondary" className="w-auto!" disabled={pending} onClick={() => start(() => router.refresh())}>
      {pending ? 'Atualizando…' : children}
    </Button>
  )
}
