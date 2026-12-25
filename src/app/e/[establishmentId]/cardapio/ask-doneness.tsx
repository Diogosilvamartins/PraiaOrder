'use client'
import { useState } from 'react'
import { Toggle } from '@/components/toggle'

export function AskDoneness({ on: saved = false }: { on?: boolean }) {
  const [on, setOn] = useState(saved)
  return <Toggle label="Perguntar o ponto da carne" name="asksDoneness" on={on} onChange={setOn} />
}
