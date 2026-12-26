'use client'
import { useRouter } from 'next/navigation'
import { useEffect, useId, useRef, useState } from 'react'
import { DRINK_NOTES, EMPTY, setQuantity, toggleNote, type Cart, type Line } from '@/app/mesa/cart'
import { Icon } from '@/components/icons'
import { locate } from '@/components/locate'
import { PlaceMap } from '@/components/map'
import { Button, Field, Notice, TextArea } from '@/components/ui'
import { parseWhatsapp } from '@/features/customer/identity'
import { useSavedIdentity } from '@/features/customer/saved-identity'
import { distanceLabel, meters } from '@/features/delivery/geo'
import { addressLine, loadAddress, saveAddress, type SavedAddress } from '@/features/delivery/saved-address'
import type { DeliveryPay, DeliveryView, PlaceDeliveryResult } from '@/features/delivery/types'
import { formatPrice, parsePrice, PRICE_INPUT } from '@/features/money'
import { DEFAULT_DONENESS, DONENESS } from '@/features/orders/doneness'
import { formatZip, parseZip } from '@/features/profile/document'

const ERRORS: Record<Extract<PlaceDeliveryResult, { error: string }>['error'], string> = {
  off: 'Este estabelecimento parou de fazer entregas agora.',
  closed: 'Fechou agora e não recebe mais pedidos. Seu carrinho continua salvo.',
  far: 'Este lugar fica fora da área de entrega.',
  online_off: 'O pagamento pelo celular foi desligado. Escolha pagar na entrega.',
  change: 'O valor para o troco precisa ser maior que o total.',
  too_many: 'Você enviou muitos pedidos seguidos. Espere alguns minutos.',
  busy: 'Muitos pedidos chegando agora. Espere alguns minutos e tente de novo.',
  invalid: 'Confira o nome, o WhatsApp e o endereço.',
  unavailable_item: 'Um item saiu do cardápio. Tire do carrinho e envie de novo.',
  doneness: 'Falta escolher o ponto da carne.',
}
const PAYS: { value: DeliveryPay; label: string; hint: string }[] = [
  { value: 'online', label: 'Agora', hint: 'Pix ou cartão' },
  { value: 'cash', label: 'Dinheiro', hint: 'Na entrega' },
  { value: 'card', label: 'Cartão', hint: 'Na entrega' },
]
const choice = (on: boolean) =>
  `flex min-h-14 flex-col items-center justify-center rounded-control border px-2 py-2 text-center leading-tight font-bold transition active:scale-[0.98] disabled:opacity-60 ${on ? 'border-brand bg-brand text-white shadow-card' : 'border-field bg-white'}`

export function Checkout({ code, view, cart, update, edit, unit, products, subtotal, closed, close }: {
  code: string; view: DeliveryView; cart: Cart; update: (cart: Cart) => void; edit: (lines: Line[], note?: string) => void
  unit: (line: Line) => number; products: Map<string, DeliveryView['menu'][number]['products'][number]>; subtotal: number; closed: boolean; close: () => void
}) {
  const router = useRouter()
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const identity = useSavedIdentity()
  const [address, setAddress] = useState<SavedAddress>(loadAddress)
  const [finding, setFinding] = useState<'here' | 'zip' | null>(null)
  const [pay, setPay] = useState<DeliveryPay>(view.online ? 'online' : 'cash')
  const [status, setStatus] = useState<'idle' | 'sending' | 'failed' | 'done'>(cart.sendKey ? 'failed' : 'idle')
  // Recarregou com um envio sem resposta: o ponto do mapa e o jeito de pagar se perderam, então dá para dizer de novo.
  const [resumed] = useState(cart.sendKey !== null)
  const [change, setChange] = useState('')
  const [message, setMessage] = useState<string>()
  const [placeError, setPlaceError] = useState<string>()
  // Campo travado não entra no FormData: ao repetir o envio, valem o nome e o WhatsApp da primeira vez.
  const sentWho = useRef<{ name: string; whatsapp: string }>(null)
  useEffect(() => { dialog.current!.showModal() }, [])

  const total = subtotal + view.feeCents
  const locked = status !== 'idle'
  const fixed = status === 'sending' || status === 'done' || (status === 'failed' && !resumed)
  const set = (change: Partial<SavedAddress>) => setAddress((now) => ({ ...now, ...change }))
  const { mode, point } = address
  const away = point && view.point ? meters(view.point, point) : null
  const far = away !== null && view.radius !== null && away > view.radius
  const hasDrink = cart.lines.some((l) => products.get(l.productId)?.station === 'bar')

  const here = async () => {
    set({ mode: 'here' })
    setPlaceError(undefined)
    setFinding('here')
    try { set({ point: await locate() }) } catch (error) { setPlaceError((error as Error).message) } finally { setFinding(null) }
  }

  const typeZip = async (text: string) => {
    const zip = parseZip(text)
    set({ zip: zip ? formatZip(zip) : text })
    if (!zip || zip === parseZip(address.zip)) return
    setFinding('zip')
    try {
      const response = await fetch(`/delivery/${code}/cep`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ zip }), signal: AbortSignal.timeout(6_000),
      })
      const { address: found } = (await response.json()) as { address: Pick<SavedAddress, 'street' | 'district' | 'city'> | null }
      if (found) set(found)
    } catch { /* sem o CEP, a pessoa digita */ } finally { setFinding(null) }
  }

  const submit = async (form: FormData) => {
    const who = (fixed && sentWho.current) || { name: String(form.get('name')).trim(), whatsapp: String(form.get('whatsapp')) }
    if (!parseWhatsapp(who.whatsapp)) return setMessage('Confira o WhatsApp com DDD, como (73) 99999-0000.')
    if (mode === 'here' && !point) return setMessage('Falta dizer onde entregar.')
    const changeFor = pay === 'cash' && change.trim() ? parsePrice(change) : null
    if (changeFor !== null && changeFor < total) return setMessage(ERRORS.change)
    const key = cart.sendKey ?? crypto.randomUUID()
    sentWho.current = who
    identity.save(who)
    saveAddress(address)
    update({ ...cart, sendKey: key, sentBy: 'delivery' })
    setStatus('sending')
    setMessage(undefined)
    try {
      const response = await fetch(`/delivery/${code}/pedido`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({
          key, ...who, address: addressLine(address), reference: address.reference, point: mode === 'here' ? point : null, pay, changeFor, note: cart.note,
          items: cart.lines.map(({ productId, quantity, optionIds, doneness }) => ({ productId, quantity, optionIds, doneness })),
        }),
      })
      if (!response.ok) throw new Error(`http ${response.status}`)
      const result = (await response.json()) as PlaceDeliveryResult
      if ('error' in result) {
        update({ ...cart, sendKey: null, sentBy: null })
        setStatus('idle')
        setMessage(ERRORS[result.error])
        return router.refresh()
      }
      update(EMPTY)
      // Continua travado até a tela do pedido chegar.
      setStatus('done')
      router.push(`/delivery/${code}/${result.id}`)
    } catch {
      // Sem resposta não dá para saber se chegou. A mesma chave devolve o mesmo pedido.
      setStatus('failed')
    }
  }

  const round = 'grid size-11 shrink-0 place-items-center rounded-full text-xl font-bold disabled:opacity-60'
  return (
    <dialog ref={dialog} className="sheet" aria-labelledby={heading} onClose={close} onClick={(event) => { if (event.target === dialog.current) dialog.current.close() }}>
      <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-line bg-canvas px-5 py-3">
        <h2 id={heading} className="text-2xl font-bold">Seu pedido</h2>
        <button type="button" aria-label="Fechar" className="rounded-control p-3 hover:bg-brand-soft" onClick={() => dialog.current!.close()}><Icon name="close" /></button>
      </div>
      {cart.lines.length === 0 && status !== 'done' ? <p className="py-16 text-center text-muted">Seu carrinho está vazio.</p> : (
        <form className="pb-safe" onSubmit={(event) => { event.preventDefault(); void submit(new FormData(event.currentTarget)) }}>
          <div className="space-y-6 p-5">
            <ul aria-label="Itens" className="space-y-3">
              {cart.lines.map((line) => {
                const product = products.get(line.productId)
                const name = product?.name ?? 'Item indisponível'
                const extras = product?.options.filter((o) => line.optionIds.includes(o.id)).map((o) => o.name) ?? []
                return (
                  <li key={line.id} className="card space-y-3 p-4!">
                    <div className="flex items-start justify-between gap-3">
                      <p className="min-w-0"><strong className="block break-words">{name}</strong><span className="text-muted">{[...extras, `${formatPrice(unit(line))} cada`].join(', ')}</span></p>
                      <strong className="whitespace-nowrap">{formatPrice(unit(line) * line.quantity)}</strong>
                    </div>
                    {product?.asksDoneness && (
                      <div role="group" aria-label={`Ponto da carne, ${name}`} className="flex flex-wrap gap-2">
                        {DONENESS.map((value) => {
                          const on = (line.doneness ?? DEFAULT_DONENESS) === value
                          return <button key={value} type="button" disabled={locked} aria-pressed={on} onClick={() => edit(cart.lines.map((l) => (l.id === line.id ? { ...l, doneness: value } : l)))} className={`min-h-11 rounded-full border px-4 text-base font-semibold ${on ? 'border-brand bg-brand text-white' : 'border-field bg-white'}`}>{value}</button>
                        })}
                      </div>
                    )}
                    <div className="flex items-center gap-3">
                      <button type="button" disabled={locked} aria-label={`Menos um ${name}`} onClick={() => edit(setQuantity(cart.lines, line.id, line.quantity - 1))} className={`${round} border border-field bg-white`}>−</button>
                      <strong className="min-w-6 text-center">{line.quantity}</strong>
                      <button type="button" disabled={locked || !product} aria-label={`Mais um ${name} no carrinho`} onClick={() => edit(setQuantity(cart.lines, line.id, line.quantity + 1))} className={`${round} bg-brand text-white`}>+</button>
                      <button type="button" disabled={locked} aria-label={`Tirar ${name} do carrinho`} onClick={() => edit(setQuantity(cart.lines, line.id, 0))} className={`${round} ml-auto text-price`}><Icon name="trash" /></button>
                    </div>
                  </li>
                )
              })}
            </ul>
            {hasDrink && (
              <div role="group" aria-label="Bebidas" className="flex flex-wrap gap-2">
                {DRINK_NOTES.map((text) => {
                  const on = cart.note.split(', ').includes(text)
                  return <button key={text} type="button" aria-pressed={on} disabled={locked} onClick={() => edit(cart.lines, toggleNote(cart.note, text))} className={`min-h-12 rounded-full border px-4 font-semibold disabled:opacity-60 ${on ? 'border-brand bg-brand text-white' : 'border-field bg-white'}`}>{text}</button>
                })}
              </div>
            )}

            <fieldset disabled={fixed} className="space-y-4">
              <legend className="mb-3 font-display text-xl font-bold">Onde entregar</legend>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" aria-pressed={mode === 'here'} className={choice(mode === 'here')} onClick={() => void here()}>
                  <span className="flex items-center gap-2"><Icon name="locate" className="size-5" />{finding === 'here' ? 'Procurando…' : 'Onde estou'}</span>
                </button>
                <button type="button" aria-pressed={mode === 'typed'} className={choice(mode === 'typed')} onClick={() => { setPlaceError(undefined); set({ mode: 'typed' }) }}>
                  <span className="flex items-center gap-2"><Icon name="pin" className="size-5" />Digitar endereço</span>
                </button>
              </div>
              {placeError && <Notice message={`${placeError} Ou digite o endereço.`} />}
              {mode === 'here' && !point && finding === null && !placeError && <p className="text-muted">Toque em Onde estou e confirme no celular. Você acerta o ponto no mapa.</p>}
              {mode === 'here' && point && (
                <>
                  <PlaceMap label="Onde entregar" className="h-64" pins={[{ ...point, id: 'home', kind: 'home', label: 'Entregar aqui' }]} onPick={fixed ? undefined : (to) => set({ point: to })} />
                  <p className="text-base text-muted">Toque no mapa para acertar o ponto.{away !== null && ` Fica a ${distanceLabel(away)} do estabelecimento.`}</p>
                  {far && <Notice message={`${ERRORS.far} Ele entrega até ${distanceLabel(view.radius!)}.`} />}
                </>
              )}
              {mode === 'typed' && (
                <>
                  <Field label={finding === 'zip' ? 'CEP, procurando…' : 'CEP (preenche o resto)'} name="zip" inputMode="numeric" autoComplete="postal-code" maxLength={9} placeholder="45530-000" value={address.zip} onChange={(e) => void typeZip(e.target.value)} />
                  <Field label="Rua" name="street" autoComplete="address-line1" maxLength={120} minLength={3} value={address.street} onChange={(e) => set({ street: e.target.value })} required />
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Número" name="number" maxLength={10} placeholder="ou s/n" value={address.number} onChange={(e) => set({ number: e.target.value })} required />
                    <Field label="Bairro" name="district" maxLength={60} value={address.district} onChange={(e) => set({ district: e.target.value })} required />
                  </div>
                  {address.city && <p className="text-muted">{address.city}</p>}
                </>
              )}
              <Field label="Ponto de referência" name="reference" maxLength={200} placeholder={mode === 'here' ? 'Em frente ao posto 5, cadeira azul' : 'Portão verde, ao lado da padaria'} value={address.reference} onChange={(e) => set({ reference: e.target.value })} />
            </fieldset>

            <fieldset disabled={fixed} className="space-y-4">
              <legend className="mb-3 font-display text-xl font-bold">Quem recebe</legend>
              <Field label="Nome" name="name" autoComplete="name" autoCapitalize="words" defaultValue={identity.name} minLength={2} maxLength={60} required />
              <Field label="WhatsApp" name="whatsapp" type="tel" inputMode="tel" autoComplete="tel" placeholder="(73) 99999-0000" defaultValue={identity.whatsapp} maxLength={30} required />
            </fieldset>

            <fieldset disabled={fixed} className="space-y-4">
              <legend className="mb-3 font-display text-xl font-bold">Como pagar</legend>
              <div className="grid auto-cols-fr grid-flow-col gap-2">
                {PAYS.filter((p) => p.value !== 'online' || view.online).map((p) => (
                  <button key={p.value} type="button" aria-pressed={pay === p.value} className={choice(pay === p.value)} onClick={() => setPay(p.value)}>{p.label}<span className="text-base font-normal">{p.hint}</span></button>
                ))}
              </div>
              {pay === 'cash' && <Field label="Troco para quanto? (se precisar)" name="change" placeholder="100,00" value={change} onChange={(e) => setChange(e.target.value)} {...PRICE_INPUT} />}
              {pay === 'online' && <p className="text-muted">O Pix ou o cartão aparece na próxima tela. O preparo começa quando o pagamento cair.</p>}
            </fieldset>
            <TextArea label="Observação" name="note" maxLength={200} value={cart.note} disabled={locked} onChange={(e) => edit(cart.lines, e.target.value)} />
          </div>
          <div className="sticky bottom-0 space-y-3 border-t border-line bg-canvas p-5 shadow-raised">
            <dl className="space-y-1">
              <div className="flex justify-between text-muted"><dt>Subtotal</dt><dd>{formatPrice(subtotal)}</dd></div>
              <div className="flex justify-between text-muted"><dt>Taxa de entrega</dt><dd>{view.feeCents ? formatPrice(view.feeCents) : 'Grátis'}</dd></div>
              <div className="flex items-baseline justify-between font-bold"><dt className="text-xl">Total</dt><dd className="text-2xl text-price">{formatPrice(total)}</dd></div>
            </dl>
            <Notice message={message} />
            <p role="status" aria-label="Situação do envio" className="font-semibold empty:hidden">
              {status === 'failed' && 'Sem resposta. O pedido está salvo neste aparelho; tente de novo, ele não será duplicado.'}
            </p>
            {/* Repetir um envio sem resposta continua valendo: ele pode ter chegado antes. */}
            <Button disabled={status === 'sending' || status === 'done' || (status === 'idle' && (closed || far || finding === 'here'))}>
              {status === 'sending' || status === 'done' ? 'Enviando…' : status === 'failed' ? 'Tentar de novo' : pay === 'online' ? 'Enviar e pagar' : 'Enviar pedido'}
            </Button>
          </div>
        </form>
      )}
    </dialog>
  )
}
