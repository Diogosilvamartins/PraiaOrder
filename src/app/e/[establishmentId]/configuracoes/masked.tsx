'use client'
import type { ComponentProps } from 'react'
import { Field } from '@/components/ui'
import { formatWhatsapp, parseBusinessPhone } from '@/features/customer/identity'
import { formatDocument, formatZip, parseDocument, parseZip } from '@/features/profile/document'

const KINDS = {
  document: { parse: parseDocument, format: formatDocument, error: 'Confira o CPF ou CNPJ: os dígitos finais não batem.', placeholder: '00.000.000/0000-00' },
  whatsapp: { parse: parseBusinessPhone, format: formatWhatsapp, error: 'Digite com DDD, como (73) 99999-0000.', placeholder: '(73) 99999-0000' },
  zip: { parse: parseZip, format: formatZip, error: 'O CEP tem 8 números.', placeholder: '45000-000' },
}

/** Opcional. Ao sair do campo põe a pontuação e avisa se não vale; vazio passa. */
export function Masked({ kind, value, ...props }: Omit<ComponentProps<typeof Field>, 'value'> & { kind: keyof typeof KINDS; value: string | null }) {
  const { parse, format, error, placeholder } = KINDS[kind]
  return (
    <Field
      {...props} placeholder={placeholder} autoComplete="off" maxLength={30} defaultValue={value ? format(value) : ''}
      onChange={(event) => event.target.setCustomValidity('')}
      onBlur={(event) => {
        const input = event.target
        const parsed = parse(input.value)
        if (parsed) input.value = format(parsed)
        input.setCustomValidity(!input.value.trim() || parsed ? '' : error)
        input.checkValidity()
      }}
    />
  )
}
