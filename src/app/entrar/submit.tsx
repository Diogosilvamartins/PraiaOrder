'use client'
import { useFormStatus } from 'react-dom'
import { Button } from '@/components/ui'

/** Com internet ruim o envio demora: o botão avisa e não deixa enviar duas vezes. */
export function Submit() {
  const { pending } = useFormStatus()
  return <Button disabled={pending}>{pending ? 'Entrando…' : 'Entrar'}</Button>
}
