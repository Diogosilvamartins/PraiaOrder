'use client'
import { useState, type FormEvent } from 'react'
import { Button, Field, TextArea } from '@/components/ui'
import type { StaffEvent } from '@/features/events/types'
import { PhotoField, type Photo } from '../cardapio/photo-field'
import { useSave } from '../use-save'
import { save } from './actions'

export function EventForm({ establishmentId, event: saved }: { establishmentId: string; event?: StaffEvent }) {
  const { form, saving, error, touch, send } = useSave(save)
  const [photo, setPhoto] = useState<Photo>({ state: 'keep' })
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    if (photo.state === 'new') data.set('image', photo.file)
    send(data)
  }
  return (
    <form ref={form} onSubmit={submit} className="card space-y-4">
      <input type="hidden" name="establishmentId" value={establishmentId} />
      {saved && <input type="hidden" name="id" value={saved.id} />}
      <input type="hidden" name="photo" value={photo.state} />
      <PhotoField label="Foto (opcional)" saved={saved?.image ?? null} photo={photo} onChange={(next) => { setPhoto(next); touch() }} />
      <Field label="Título" name="title" placeholder="Samba ao vivo" maxLength={80} required defaultValue={saved?.title} />
      <Field label="Dia e hora (vazio para promoção sem data)" name="when" type="datetime-local" defaultValue={saved?.when} />
      <TextArea label="Descrição (opcional)" name="description" maxLength={300} defaultValue={saved?.description} />
      {error && <p role="alert" className="font-semibold text-price">{error}</p>}
      <Button disabled={saving}>{saving ? 'Salvando…' : saved ? 'Salvar evento' : 'Criar evento'}</Button>
    </form>
  )
}
