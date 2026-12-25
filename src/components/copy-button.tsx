'use client'
import { useState } from 'react'
import { Button } from './ui'

export function CopyButton({ text, children }: { text: string; children: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setState('done')
    } catch { setState('failed') }
    setTimeout(() => setState('idle'), 2500)
  }
  return (
    <Button type="button" variant="secondary" className="w-auto!" onClick={() => void copy()}>
      {state === 'done' ? 'Copiado' : state === 'failed' ? 'Não deu para copiar' : children}
    </Button>
  )
}
