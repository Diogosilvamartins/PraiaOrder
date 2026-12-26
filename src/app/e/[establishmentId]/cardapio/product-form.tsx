'use client'
import { useState, type FormEvent } from 'react'
import { Button, Field, Select, TextArea } from '@/components/ui'
import { DEFAULT_CMV, type CostLine, type Ingredient } from '@/features/menu/pricing'
import type { Product } from '@/features/menu/manage'
import { inputPrice, parsePrice, PRICE_INPUT } from '@/features/money'
import { useSave } from '../use-save'
import { save } from './actions'
import { AskDoneness } from './ask-doneness'
import { Costs } from './costs'
import { NeedsPrep } from './needs-prep'
import { PhotoField, type Photo } from './photo-field'

/** Um só formulário para criar e editar. Se algo falhar, nada do que foi digitado se perde. */
export function ProductForm({ establishmentId, categories, ingredients, product, categoryId }: {
  establishmentId: string; categories: { id: string; name: string; station: Product['station'] }[]; ingredients: Ingredient[]
  product?: Product; categoryId?: string
}) {
  const { form, saving, error, touch, send } = useSave(save)
  const [price, setPrice] = useState(product ? inputPrice(product.price_cents) : '')
  const [group, setGroup] = useState(product?.category_id ?? categories.find((c) => c.id === categoryId)?.id ?? categories[0]?.id)
  // Até alguém escolher, quem prepara é o da categoria.
  const [picked, setPicked] = useState<string | undefined>(product?.station)
  const station = picked ?? categories.find((c) => c.id === group)?.station
  // Produto novo do bar não vem respondido: quem cadastra precisa dizer.
  const [prep, setPrep] = useState(product ? (product.needs_prep ? 'yes' : 'no') : '')
  const [photo, setPhoto] = useState<Photo>({ state: 'keep' })
  const [lines, setLines] = useState<CostLine[]>(product?.costs ?? [])
  const [cmv, setCmv] = useState(String(product?.cmv ?? DEFAULT_CMV))

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    if (photo.state === 'new') data.set('image', photo.file)
    send(data)
  }

  return (
    <form ref={form} onSubmit={submit} className="space-y-5">
      <input type="hidden" name="establishmentId" value={establishmentId} />
      {product && <input type="hidden" name="id" value={product.id} />}
      <input type="hidden" name="photo" value={photo.state} />
      <input type="hidden" name="costs" value={JSON.stringify(lines)} />
      <div className="card space-y-4">
        <PhotoField saved={product?.image ?? null} photo={photo} onChange={(next) => { setPhoto(next); touch() }} />
        <Select label="Categoria" name="categoryId" value={group} onChange={(e) => setGroup(e.target.value)}>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        <Field label="Produto" name="name" maxLength={80} required defaultValue={product?.name} />
        <TextArea label="Descrição (opcional)" name="description" maxLength={300} defaultValue={product?.description} />
        <Field label="Preço de Venda" name="price" placeholder="12,50" {...PRICE_INPUT} required value={price} onChange={(e) => setPrice(e.target.value)} />
        <Select label="Quem prepara" name="station" value={station} onChange={(e) => setPicked(e.target.value)}>
          <option value="kitchen">Cozinha</option>
          <option value="bar">Bar</option>
        </Select>
        {station === 'bar' && <NeedsPrep value={prep} onChange={(next) => { setPrep(next); touch() }} />}
        <AskDoneness on={product?.asks_doneness} />
      </div>
      <Costs
        ingredients={ingredients} lines={lines} onLines={(next) => { setLines(next); touch() }}
        cmv={cmv} onCmv={setCmv} price={parsePrice(price)} onPrice={(cents) => { setPrice(inputPrice(cents)); touch() }}
      />
      {error && <p role="alert" className="font-semibold text-price">{error}</p>}
      <div className="sticky bottom-0 -mx-5 border-t border-line bg-canvas px-5 py-3">
        <Button disabled={saving}>{saving ? 'Salvando…' : product ? 'Salvar produto' : 'Criar produto'}</Button>
      </div>
    </form>
  )
}
