'use client'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Notice } from '@/components/ui'
import type { CustomerView, PlaceResult } from '@/features/customer/session'
import { formatPrice } from '@/features/money'
import { DEFAULT_DONENESS, DONENESS } from '@/features/orders/doneness'
import { EMPTY, loadCart, saveCart, type Cart } from './cart'
import { Offline } from './online'

const ERRORS = {
  session: 'Sua sessão acabou. Leia o QR de novo.',
  invalid: 'Não deu para ler o pedido. Confira o carrinho.',
  unavailable_item: 'Um item saiu do cardápio. Remova e envie de novo.',
  closed: 'Fechou agora e não recebe mais pedidos. Seu carrinho continua salvo.',
  minimum: 'Este pedido está abaixo do mínimo. Adicione mais algum item.',
  doneness: 'Falta escolher o ponto da carne. Tire o item do carrinho e adicione de novo.',
  too_many: 'Você enviou muitos pedidos seguidos. Espere alguns minutos ou chame o garçom.',
}
const TIMEOUT_MS = 15_000
const MAX_LINES = 30
// Só aparecem as do que está no carrinho.
const QUICK_NOTES = [
  { station: 'bar', label: 'Bebidas', texts: ['Sem gelo', 'Sem açúcar', 'Gelo e limão'] },
  { station: 'kitchen', label: 'Comidas', texts: ['Sem cebola', 'Pouco sal'] },
]
/** Marcar uma desmarca a outra. */
const OPPOSITE: Record<string, string> = { 'Sem gelo': 'Gelo e limão', 'Gelo e limão': 'Sem gelo' }

/** `fetch` e não server action: o Next enfileira ações, e um envio preso travaria a nova tentativa. */
async function post(body: unknown): Promise<PlaceResult> {
  const response = await fetch('/mesa/pedido', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`http ${response.status}`)
  return response.json()
}

export function Ordering({ spotId, sessionId, menu, closed, minimumCents, orderedCents }: {
  spotId: string; sessionId: string; menu: CustomerView['menu']; closed: boolean
  /** O mínimo conta o que a mesa já pediu na comanda aberta. */
  minimumCents: number; orderedCents: number
}) {
  const router = useRouter()
  const [cart, setCart] = useState<Cart>(EMPTY)
  const [loaded, setLoaded] = useState(false)
  const [status, setStatus] = useState<'idle' | 'sending' | 'failed'>('idle')
  const [message, setMessage] = useState<string>()
  const busy = useRef(false)
  const [added, setAdded] = useState<string>()
  const products = new Map(menu.flatMap((c) => c.products).map((p) => [p.id, p]))

  useEffect(() => {
    // O localStorage só existe no navegador, por isso o carrinho entra depois da primeira pintura.
    /* eslint-disable react-hooks/set-state-in-effect -- roda uma vez por mesa; no servidor não há carrinho */
    const saved = loadCart(spotId)
    if (saved.sendKey && saved.sentBy !== sessionId) {
      // A chave só vale na sessão em que foi enviada: repetir aqui poderia criar um segundo pedido.
      const released = { ...saved, sendKey: null, sentBy: null }
      saveCart(spotId, released)
      setCart(released)
      setMessage('Não sabemos se o último envio chegou. Confira com o garçom antes de enviar de novo.')
    } else {
      setCart(saved)
      if (saved.sendKey) setStatus('failed')
    }
    setLoaded(true)
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [spotId, sessionId])

  const update = useCallback((next: Cart) => {
    setCart(next)
    saveCart(spotId, next)
  }, [spotId])

  const notesFor = (lines: Cart['lines']) =>
    QUICK_NOTES.filter(({ station }) => lines.some((l) => products.get(l.productId)?.station === station))

  /** Tirou a última bebida, sai também o "Sem gelo". O que a pessoa escreveu fica. */
  const noteFor = (lines: Cart['lines']) => {
    const kept = notesFor(lines)
    const orphans = QUICK_NOTES.filter((group) => !kept.includes(group)).flatMap((group) => group.texts)
    return cart.note.split(', ').filter((part) => !orphans.includes(part)).join(', ')
  }

  /** Só é chamada sem envio pendente; a mudança vira um pedido novo, com chave nova. */
  const edit = (lines: Cart['lines'], note = noteFor(lines)) => {
    setStatus('idle')
    setMessage(undefined)
    update({ lines, note, sendKey: null, sentBy: null })
  }

  const submit = useCallback(async (current: Cart) => {
    if (busy.current || !current.lines.length) return
    busy.current = true
    const sendKey = current.sendKey ?? crypto.randomUUID()
    update({ ...current, sendKey, sentBy: sessionId })
    setStatus('sending')
    setMessage(undefined)
    try {
      const result = await post({ key: sendKey, note: current.note, items: current.lines.map(({ productId, quantity, optionIds, doneness }) => ({ productId, quantity, optionIds, doneness })) })
      if ('number' in result) {
        update(EMPTY)
        setStatus('idle')
        setMessage(`Pedido ${result.number} recebido.`)
        router.refresh()
      } else {
        // Com a sessão encerrada, a chave fica: a próxima leitura do QR avisa que o envio é incerto.
        update(result.error === 'session' ? { ...current, sendKey } : { ...current, sendKey: null, sentBy: null })
        setStatus('idle')
        setMessage(ERRORS[result.error])
        if (result.error !== 'session') router.refresh()
      }
    } catch {
      // Sem resposta não dá para saber se chegou. A mesma chave torna a repetição segura.
      setStatus('failed')
    } finally {
      busy.current = false
    }
  }, [router, update, sessionId])

  useEffect(() => {
    if (status !== 'failed') return
    const retry = () => void submit(cart)
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [status, cart, submit])

  const unit = (line: Cart['lines'][number]) => {
    const product = products.get(line.productId)
    return product ? product.priceCents + product.options.filter((o) => line.optionIds.includes(o.id)).reduce((t, o) => t + o.priceCents, 0) : 0
  }
  const total = cart.lines.reduce((t, line) => t + unit(line) * line.quantity, 0)
  const missing = minimumCents - orderedCents - total
  // Enquanto não se sabe se o envio chegou, o carrinho não muda: só repetir o mesmo pedido.
  const locked = status !== 'idle'

  useEffect(() => {
    if (!added) return
    const timer = setTimeout(() => setAdded(undefined), 1200)
    return () => clearTimeout(timer)
  }, [added])

  const add = (productId: string, optionIds: string[], doneness?: string) => {
    // Resposta ao toque: o botão confirma e o aparelho vibra, onde houver suporte.
    setAdded(productId)
    navigator.vibrate?.(30)
    const same = cart.lines.find((l) => l.productId === productId && l.doneness === doneness && [...l.optionIds].sort().join() === [...optionIds].sort().join())
    if (same) return edit(cart.lines.map((l) => (l === same ? { ...l, quantity: Math.min(20, l.quantity + 1) } : l)))
    if (cart.lines.length >= MAX_LINES) return setMessage('O carrinho está cheio. Envie este pedido e faça outro.')
    edit([...cart.lines, { id: crypto.randomUUID(), productId, optionIds, doneness, quantity: 1 }])
  }

  const count = cart.lines.reduce((t, line) => t + line.quantity, 0)

  const inCart = (productId: string) => cart.lines.reduce((t, l) => (l.productId === productId ? t + l.quantity : t), 0)
  /** Tira um da última linha deste item, sem precisar ir até o carrinho. */
  const undo = (productId: string) => {
    const last = cart.lines.findLast((l) => l.productId === productId)
    if (!last) return
    edit(last.quantity > 1
      ? cart.lines.map((l) => (l === last ? { ...l, quantity: l.quantity - 1 } : l))
      : cart.lines.filter((l) => l !== last))
  }
  const toggleNote = (text: string) => {
    const parts = cart.note.split(', ').filter(Boolean)
    const next = parts.includes(text) ? parts.filter((p) => p !== text) : [...parts.filter((p) => p !== OPPOSITE[text]), text]
    edit(cart.lines, next.join(', ').slice(0, 200))
  }

  return (
    <>
      <Offline />
      {menu.length > 1 && (
        <nav aria-label="Categorias" className="sticky top-0 z-10 -mx-4 flex gap-2 overflow-x-auto bg-canvas/95 px-4 py-3 backdrop-blur md:-mx-6 md:px-6">
          {menu.map((category) => (
            <a key={category.id} href={`#${category.id}`} className="flex min-h-12 shrink-0 items-center rounded-full border border-line bg-white px-5 font-semibold shadow-card">{category.name}</a>
          ))}
        </nav>
      )}
      {menu.map((category) => (
        <section key={category.id} aria-labelledby={category.id} className="space-y-4">
          <h2 id={category.id} className="scroll-mt-24 text-2xl font-bold">{category.name}</h2>
          <ul className="grid gap-4 md:grid-cols-2">
            {category.products.map((product) => (
              <li key={product.id}>
                <form
                  className="card flex h-full flex-col gap-3"
                  onSubmit={(event) => {
                    event.preventDefault()
                    const form = new FormData(event.currentTarget)
                    add(product.id, form.getAll('option').map(String), form.get('doneness')?.toString())
                    event.currentTarget.reset()
                  }}
                >
                  <p className="flex items-start justify-between gap-3">
                    <span className="font-display text-xl font-bold">{product.name}</span>
                    <span className="text-xl font-bold whitespace-nowrap text-price">{formatPrice(product.priceCents)}</span>
                  </p>
                  {product.description && <p className="text-muted">{product.description}</p>}
                  {product.options.map((option) => (
                    <label key={option.id} className="flex min-h-12 items-center gap-3">
                      <input className="size-7 accent-brand" type="checkbox" name="option" value={option.id} />
                      {option.name} (+ {formatPrice(option.priceCents)})
                    </label>
                  ))}
                  {product.asksDoneness && (
                    <fieldset>
                      <legend className="font-semibold">Ponto da carne</legend>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {DONENESS.map((point) => (
                          <label key={point} className="flex min-h-12 cursor-pointer items-center rounded-full border border-field bg-white px-4 font-semibold has-checked:border-brand has-checked:bg-brand has-checked:text-white has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand-deep">
                            <input type="radio" name="doneness" value={point} defaultChecked={point === DEFAULT_DONENESS} className="sr-only" />{point}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  )}
                  <div className="mt-auto flex gap-2">
                    <Button disabled={!loaded || locked || closed} aria-label={`Adicionar ${product.name}`}>
                      {added === product.id ? 'Adicionado ✓' : 'Adicionar'}
                    </Button>
                    {inCart(product.id) > 0 && (
                      <Button type="button" variant="secondary" className="w-auto! shrink-0" disabled={locked} aria-label={`Desfazer ${product.name}`} onClick={() => undo(product.id)}>
                        − {inCart(product.id)}
                      </Button>
                    )}
                  </div>
                </form>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <section aria-labelledby="cart" className="card scroll-mt-24 space-y-4 shadow-raised">
        <h2 id="cart" className="text-2xl font-bold">Carrinho</h2>
        <Notice message={message} good={message?.endsWith('recebido.')} />
        {cart.lines.length === 0 ? <p>Nada no carrinho ainda.</p> : (
          <>
            <ul className="divide-y divide-line">
              {cart.lines.map((line) => {
                const product = products.get(line.productId)
                const name = product?.name ?? 'Item indisponível'
                const quantity = (n: number) => edit(n < 1
                  ? cart.lines.filter((l) => l.id !== line.id)
                  : cart.lines.map((l) => (l.id === line.id ? { ...l, quantity: Math.min(20, n) } : l)))
                return (
                  <li key={line.id} className="space-y-2 py-3">
                    <p className="flex justify-between gap-3 font-semibold"><span>{line.quantity}x {name}</span><span>{formatPrice(unit(line) * line.quantity)}</span></p>
                    <p>{[line.doneness, ...(product?.options.filter((o) => line.optionIds.includes(o.id)).map((o) => o.name) ?? [])].filter(Boolean).join(', ')}</p>
                    <div className="grid grid-cols-2 gap-2">
                      <Button type="button" variant="secondary" disabled={locked} aria-label={`Tirar um ${name}`} onClick={() => quantity(line.quantity - 1)}>−</Button>
                      <Button type="button" variant="secondary" disabled={locked} aria-label={`Mais um ${name}`} onClick={() => quantity(line.quantity + 1)}>+</Button>
                    </div>
                  </li>
                )
              })}
            </ul>
            {notesFor(cart.lines).map(({ label, texts }) => (
              <div key={label} role="group" aria-label={label}>
                <p aria-hidden="true" className="mb-2 font-semibold">{label}</p>
                <div className="flex flex-wrap gap-2">
                  {texts.map((text) => {
                    const on = cart.note.split(', ').includes(text)
                    return (
                      <button
                        key={text} type="button" aria-pressed={on} disabled={locked} onClick={() => toggleNote(text)}
                        className={`min-h-12 rounded-full border px-4 font-semibold disabled:opacity-60 ${on ? 'border-brand bg-brand text-white' : 'border-field bg-white'}`}
                      >
                        {text}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
            <label className="block font-semibold">
              Observação
              <textarea className="mt-1.5 w-full rounded-control border border-field p-3 font-normal" maxLength={200} value={cart.note} disabled={locked} onChange={(e) => edit(cart.lines, e.target.value)} />
            </label>
            <p className="text-xl font-bold">Total: {formatPrice(total)}</p>
            <p role="status" aria-label="Situação do envio" className="font-semibold">
              {status === 'sending' && 'Enviando…'}
              {status === 'failed' && 'Sem resposta. O pedido está salvo neste aparelho; tente de novo, ele não será duplicado.'}
              {status === 'idle' && 'Salvo neste aparelho. Ainda não enviado.'}
            </p>
            {missing > 0 && status === 'idle' && (
              <p className="rounded-control bg-warn-soft p-3 font-semibold text-warn">Pedido mínimo de {formatPrice(minimumCents)}. Faltam {formatPrice(missing)}.</p>
            )}
            {/* Repetir um envio sem resposta continua valendo: ele pode ter chegado antes. */}
            <Button type="button" disabled={status === 'sending' || (status === 'idle' && (closed || missing > 0))} onClick={() => void submit(cart)}>
              {status === 'failed' ? 'Tentar de novo' : 'Enviar pedido'}
            </Button>
          </>
        )}
      </section>
      {count > 0 && (
        <a href="#cart" className="fixed inset-x-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-20 mx-auto flex min-h-14 max-w-md items-center justify-between rounded-full bg-brand-deep px-6 font-bold text-white shadow-pop">
          <span>Ver carrinho ({count})</span><span>{formatPrice(total)}</span>
        </a>
      )}
    </>
  )
}
