'use client'
import { useRouter } from 'next/navigation'
import { useRef, useState, useTransition } from 'react'
import { MESSAGES } from '@/features/messages'

/** Salva um formulário de gaveta sem navegar: se falhar, nada do que foi digitado se perde. */
export function useSave(save: (data: FormData) => Promise<string>) {
  const router = useRouter()
  const form = useRef<HTMLFormElement>(null)
  const [saving, start] = useTransition()
  const [error, setError] = useState('')
  /** O que muda por botão também conta como digitado: a gaveta avisa antes de jogar fora. */
  const touch = () => form.current?.dispatchEvent(new Event('input', { bubbles: true }))

  const send = (data: FormData) => start(async () => {
    setError('')
    try {
      const result = await save(data)
      if (result !== 'ok') return setError(MESSAGES[result])
      form.current?.closest('dialog')?.close()
      const url = new URL(window.location.href)
      url.searchParams.set('m', 'ok')
      router.replace(url.pathname + url.search)
      router.refresh()
    } catch {
      setError('Sem resposta. O que você digitou continua aqui; toque em salvar de novo.')
    }
  })
  return { form, saving, error, touch, send }
}
