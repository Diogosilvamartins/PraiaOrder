'use client'
import { useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { shrink } from '@/components/shrink'
import { Button } from '@/components/ui'

/** 'keep' não mexe na foto salva; 'new' leva a escolhida agora. Só vai para o banco junto com o produto. */
export type Photo = { state: 'keep' | 'remove' } | { state: 'new'; file: Blob; preview: string }

const asDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result))
  reader.onerror = () => reject(reader.error)
  reader.readAsDataURL(blob)
})

export function PhotoField({ label = 'Foto do produto', saved, photo, onChange }: { label?: string; saved: string | null; photo: Photo; onChange: (photo: Photo) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const shown = photo.state === 'new' ? photo.preview : photo.state === 'keep' && saved ? `/imagem/${saved}` : null

  const choose = async (file: File) => {
    setError('')
    try {
      const small = await shrink(file, 'product')
      onChange({ state: 'new', file: small, preview: await asDataUrl(small) })
    } catch {
      setError('Não deu para abrir esta imagem. Escolha outra.')
    }
  }

  return (
    <div className="space-y-2">
      <p className="font-semibold">{label}</p>
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex h-24 w-32 shrink-0 items-center justify-center overflow-hidden rounded-control border border-line bg-white">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {shown ? <img src={shown} alt={label} className="size-full object-cover" /> : <Icon name="image" className="size-8 text-field" />}
        </span>
        <input
          ref={input} type="file" accept="image/*" className="sr-only" tabIndex={-1} aria-label="Arquivo da foto"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void choose(file)
          }}
        />
        <Button type="button" variant="secondary" className="w-auto!" onClick={() => input.current?.click()}>{shown ? 'Trocar foto' : 'Escolher foto'}</Button>
        {shown && <Button type="button" variant="danger" className="w-auto!" onClick={() => onChange({ state: saved ? 'remove' : 'keep' })}>Tirar foto</Button>}
      </div>
      {error && <p role="alert" className="font-semibold text-price">{error}</p>}
    </div>
  )
}
