'use client'
import { useRouter } from 'next/navigation'
import { useRef, useState, useTransition } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui'
import { changeImage } from './actions'

const SIZES = { logo: [512, 512], banner: [1200, 400] } as const
const ERRORS = { bad: 'Imagem grande demais ou inválida. Tente outra.', forbidden: 'Você não tem permissão para isso.' }

/** Reduz no aparelho: economiza a internet, cabe no banco e tira a localização que o celular grava na foto. */
async function shrink(file: File, kind: keyof typeof SIZES): Promise<Blob> {
  const [width, height] = SIZES[kind]
  const image = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  context.fillStyle = '#fff'
  context.fillRect(0, 0, width, height)
  // A logo aparece inteira; a capa preenche a faixa e corta a sobra.
  const scale = (kind === 'logo' ? Math.min : Math.max)(width / image.width, height / image.height)
  const [w, h] = [image.width * scale, image.height * scale]
  context.drawImage(image, (width - w) / 2, (height - h) / 2, w, h)
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('jpeg'))), 'image/jpeg', 0.85))
}

/** Escolheu a foto, já está salva: não depende do botão Salvar. */
export function ImageField({ establishmentId, kind, label, hint, id }: {
  establishmentId: string; kind: keyof typeof SIZES; label: string; hint: string; id: string | null
}) {
  const router = useRouter()
  const input = useRef<HTMLInputElement>(null)
  const [pending, start] = useTransition()
  const [error, setError] = useState('')

  const send = (file: File | null) => start(async () => {
    setError('')
    try {
      const form = new FormData()
      form.set('establishmentId', establishmentId)
      form.set('kind', kind)
      if (file) form.set('file', await shrink(file, kind))
      const result = await changeImage(form)
      if (result !== 'ok') return setError(ERRORS[result])
      router.refresh()
    } catch {
      setError('Não deu para enviar esta imagem. Tente de novo ou escolha outra.')
    }
  })

  return (
    <div className="space-y-2">
      <p className="font-semibold">{label}</p>
      <div className="flex flex-wrap items-center gap-3">
        <span className={`flex h-20 shrink-0 items-center justify-center overflow-hidden rounded-control border border-line bg-white ${kind === 'logo' ? 'w-20' : 'w-60 max-w-full'}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {id ? <img src={`/imagem/${id}`} alt={label} className="size-full object-contain" /> : <Icon name="image" className="size-8 text-field" />}
        </span>
        <input
          ref={input} type="file" accept="image/*" className="sr-only" tabIndex={-1} aria-label={`Arquivo: ${label}`}
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) send(file)
          }}
        />
        <Button type="button" variant="secondary" className="w-auto!" disabled={pending} onClick={() => input.current?.click()}>
          {pending ? 'Salvando…' : id ? `Trocar ${label.toLowerCase()}` : `Escolher ${label.toLowerCase()}`}
        </Button>
        {id && <Button type="button" variant="danger" className="w-auto!" disabled={pending} aria-label={`Remover ${label.toLowerCase()}`} onClick={() => send(null)}>Remover</Button>}
      </div>
      <p className="text-base text-muted">{hint}</p>
      {error && <p role="alert" className="font-semibold text-price">{error}</p>}
    </div>
  )
}
