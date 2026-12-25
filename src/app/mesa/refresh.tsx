'use client'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui'

export function Refresh() {
  const router = useRouter()
  return <Button variant="secondary" onClick={() => router.refresh()}>Atualizar situação</Button>
}
