'use client'
import type { ComponentProps } from 'react'
import { Button } from './ui'

/** Botão que pergunta antes de enviar o formulário. */
export function ConfirmButton({ confirm, ...props }: ComponentProps<typeof Button> & { confirm: string }) {
  return <Button {...props} onClick={(event) => { if (!window.confirm(confirm)) event.preventDefault() }} />
}
