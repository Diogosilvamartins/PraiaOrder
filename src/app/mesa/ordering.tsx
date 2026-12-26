'use client'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from '@/components/icons'
import { Button, Notice, TextArea } from '@/components/ui'
import type { CustomerView, PlaceResult } from '@/features/customer/session'
import { formatPrice } from '@/features/money'
import { addLine, EMPTY, loadCart, removeOne, saveCart, withoutDrinkNotes, type Cart, type Line } from './cart'
import { CartLines, unitCents } from './cart-lines'
import { CartBar, Catalog, type Product } from './catalog'
import { Offline } from './online'

const ERRORS = {
  session: 'Sua sessão acabou. Leia o QR de novo.',
  invalid: 'Não deu para ler o pedido. Confira o carrinho.',
  unavailable_item: 'Um item saiu do cardápio. Remova e envie de novo.',
  closed: 'Fechou agora e não recebe mais pedidos. Seu carrinho continua salvo.',
  identify: 'Diga seu nome e WhatsApp antes de pedir.',
  doneness: 'Falta escolher o ponto da carne. Tire o item do carrinho e adicione de novo.',
  too_many: 'Você enviou muitos pedidos seguidos. Espere alguns minutos ou chame o garçom.',
}
const TIMEOUT_MS = 15_000

/** `fetch` e não server action: o Next enfileira ações, e um envio preso travaria a nova tentativa. */
async function post(body: unknown): Promise<PlaceResult> {
  const response = await fetch('/mesa/pedido', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`http ${response.status}`)
  return response.json()
}

/** `idle` ocupa o lugar da barra do carrinho enquanto ele está vazio. */
export function Ordering({ spotId, sessionId, menu, closed, onPlaced, idle }: {
  spotId: string; sessionId: string; menu: CustomerView['menu']; closed: boolean; onPlaced: (number: number) => void; idle: ReactNode
}) {
  const router = useRouter()
  const [cart, setCart] = useState<Cart>(EMPTY)
  const [loaded, setLoaded] = useState(false)
  const [status, setStatus] = useState<'idle' | 'sending' | 'failed'>('idle')
  const [message, setMessage] = useState<string>()
  const busy = useRef(false)
  const [open, setOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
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

  const hasDrink = (lines: Cart['lines']) => lines.some((l) => products.get(l.productId)?.station === 'bar')

  const noteFor = (lines: Cart['lines']) => (hasDrink(lines) ? cart.note : withoutDrinkNotes(cart.note))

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
        setOpen(false)
        onPlaced(result.number)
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
  }, [router, update, sessionId, onPlaced])

  useEffect(() => {
    if (status !== 'failed') return
    const retry = () => void submit(cart)
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [status, cart, submit])

  const total = cart.lines.reduce((t, line) => t + unitCents(products, line) * line.quantity, 0)
  // Enquanto não se sabe se o envio chegou, o carrinho não muda: só repetir o mesmo pedido.
  const locked = status !== 'idle'

  useEffect(() => {
    if (open) dialog.current?.showModal()
    else dialog.current?.close()
  }, [open])

  const add = (product: Product, adding: Pick<Line, 'optionIds' | 'doneness'>) => {
    // Resposta ao toque: o botão mostra a quantidade e o aparelho vibra, onde houver suporte.
    navigator.vibrate?.(30)
    const lines = addLine(cart.lines, { productId: product.id, ...adding })
    if (!lines) return setMessage('O carrinho está cheio. Envie este pedido e faça outro.')
    edit(lines)
  }
  const count = cart.lines.reduce((t, line) => t + line.quantity, 0)

  return (
    <>
      <Offline />
      {message && !open && <Notice message={message} />}
      {status === 'failed' && !open && <Notice message="Falta terminar o envio do seu pedido. Abra o carrinho e toque em Tentar de novo." />}
      <Catalog menu={menu} lines={cart.lines} disabled={!loaded || locked || closed} add={add} remove={(product) => edit(removeOne(cart.lines, product.id))} />
      {count === 0 ? idle : !open && <CartBar count={count} cents={total} onClick={() => setOpen(true)} />}
      <dialog
        ref={dialog} className="sheet" aria-labelledby="cart" onClose={() => setOpen(false)}
        onClick={(event) => { if (event.target === dialog.current) setOpen(false) }}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-line bg-canvas px-5 py-3">
          <h2 id="cart" className="text-2xl font-bold">Seu pedido</h2>
          <button type="button" aria-label="Fechar" className="rounded-control p-3 hover:bg-brand-soft" onClick={() => setOpen(false)}><Icon name="close" /></button>
        </div>
        {count === 0 ? <p className="py-16 text-center text-muted">Seu carrinho está vazio.</p> : (
          <div className="pb-safe">
            <div className="space-y-5 p-5">
              <CartLines cart={cart} products={products} locked={locked} edit={edit} />
              <TextArea label="Observação" maxLength={200} value={cart.note} disabled={locked} onChange={(e) => edit(cart.lines, e.target.value)} />
            </div>
            <div className="sticky bottom-0 space-y-3 border-t border-line bg-canvas p-5 shadow-raised">
              <p className="flex items-baseline justify-between font-bold"><span className="text-xl">Total</span><span className="text-2xl text-price">{formatPrice(total)}</span></p>
              <Notice message={message} />
              <p role="status" aria-label="Situação do envio" className="font-semibold empty:hidden">
                {status === 'failed' && 'Sem resposta. O pedido está salvo neste aparelho; tente de novo, ele não será duplicado.'}
              </p>
              {/* Repetir um envio sem resposta continua valendo: ele pode ter chegado antes. */}
              <Button type="button" disabled={status === 'sending' || (status === 'idle' && closed)} onClick={() => void submit(cart)}>
                {status === 'sending' ? 'Enviando…' : status === 'failed' ? 'Tentar de novo' : 'Enviar pedido'}
              </Button>
            </div>
          </div>
        )}
      </dialog>
    </>
  )
}
