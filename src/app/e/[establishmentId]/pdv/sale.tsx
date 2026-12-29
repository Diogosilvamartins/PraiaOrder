'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { CategoryName } from '@/components/category-name'
import { ReasonButton } from '@/components/reason-button'
import { Icon } from '@/components/icons'
import { useRemembered } from '@/components/remembered'
import { Toggle } from '@/components/toggle'
import { Button, buttonClass, Empty, Field, Notice, Select } from '@/components/ui'
import { CASH_INPUT, formatPrice, inputPrice, parseCash } from '@/features/money'
import { DEFAULT_DONENESS, DONENESS } from '@/features/orders/doneness'
import { billsFor, serviceOn } from '@/features/pdv/math'
import type { PayMethod, PdvSpot, PdvView, SaleResult, SimilarCheckout } from '@/features/pdv/types'
import { Paper, type Sold } from './print'
import { send } from './send'
import { RefundBalance, Verifying } from '../comandas/pay'

const METHODS: [PayMethod, string][] = [['cash', 'Dinheiro'], ['pix', 'Pix'], ['credit', 'Crédito'], ['debit', 'Débito']]
const STATUS: Record<PdvSpot['status'], string> = { open: 'comanda aberta', free: 'livre', occupied: 'ocupada', reserved: 'reservada', paid: 'paga' }
const ERRORS = {
  offline: 'Conecte o Mercado Pago para usar o checkout online.',
  forbidden: 'Você não pode vender por aqui.',
  invalid: 'Confira a venda e tente de novo.',
  cash_closed: 'O caixa está fechado. Abra o caixa para receber.',
  reserved: 'Há pagamento online em confirmação nesta conta, e o valor passa do disponível. Nada foi lançado.',
  gone: 'Esta mesa não existe mais. Escolha outra.',
  unavailable_item: 'Um item saiu do cardápio. Tire da venda e finalize de novo.',
  doneness: 'Escolha o ponto da carne.',
  price: 'O preço ou a taxa mudou agora. Confira o novo total e finalize de novo.',
}

type Line = { id: string; productId: string; optionIds: string[]; doneness?: string; quantity: number }
type Draft = {
  onlineKind?: 'pix' | 'card'
  lines: Line[]; note: string; /** 'balcao', 'viagem', 'outro' ou o id da mesa. */ to: string; other: string; method: PayMethod | null; handed: boolean
  /** Um envio sem resposta: até saber se chegou, a venda não muda, só se repete. */ sent: { separateFrom?: string; key: string; method: PayMethod | null } | null
}
const EMPTY: Draft = { lines: [], note: '', to: 'balcao', other: '', method: null, handed: false, sent: null }
const PLACES: Record<string, string> = { balcao: 'Balcão', viagem: 'Viagem' }
const plain = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()

/** Com `table`, é o pedido lançado direto na mesa: sem escolher o lugar e sem receber. */
export function Sale({ establishmentId, establishment, view, cashOpen, table, canRequest = false, manager = false }: {
  establishmentId: string; establishment: string; view: PdvView; cashOpen: boolean; canRequest?: boolean; table?: string; /** Dono ou gerente. */ manager?: boolean
}) {
  const empty = table ? { ...EMPTY, to: table } : EMPTY
  const router = useRouter()
  // Sobrevive a trocar de tela no meio da venda.
  const [draft, setDraft] = useRemembered<Draft>(`pdv:${establishmentId}:${table ?? ''}`, empty)
  const [received, setReceived] = useState('')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<string | null>(null)
  const [similar, setSimilar] = useState<SimilarCheckout | null>(null)
  const [sending, setSending] = useState(false)
  const paying = cashOpen && !table
  const [error, setError] = useState('')
  const [sold, setSold] = useState<(Sold & { key: string }) | null>(null)
  const [request, setRequest] = useState<{ key: string; sent: boolean } | null>(null)
  const [paper, setPaper] = useState<{ kind: 'receipt' | 'ticket' } | null>(null)
  const busy = useRef(false)

  const products = new Map(view.menu.flatMap((c) => c.products).map((p) => [p.id, p]))
  const spot = view.spots.find((s) => s.id === draft.to)
  const place = spot ? `${spot.name} (${spot.sector})` : PLACES[draft.to] ?? draft.other.trim()
  const unit = (line: Line) => {
    const product = products.get(line.productId)
    return product ? product.priceCents + product.options.filter((o) => line.optionIds.includes(o.id)).reduce((t, o) => t + o.priceCents, 0) : 0
  }
  const subtotal = draft.lines.reduce((t, line) => t + unit(line) * line.quantity, 0)
  const service = spot && !spot.waived ? serviceOn(subtotal, view.servicePercent) : 0
  const total = subtotal + service
  const count = draft.lines.reduce((t, line) => t + line.quantity, 0)
  const given = parseCash(received)
  const locked = sending || draft.sent !== null
  const missing = draft.lines.some((l) => !products.has(l.productId))

  const change = (next: Partial<Draft>) => {
    if (locked) return
    setError('')
    setSimilar(null)
    setDraft({ ...draft, ...next })
  }
  const setLine = (id: string, next: Partial<Line>) => change({ lines: draft.lines.map((l) => (l.id === id ? { ...l, ...next } : l)).filter((l) => l.quantity > 0) })
  /** Um toque já põe na venda; ponto e adicionais se ajustam na linha. */
  const add = (productId: string) => {
    if (locked) return
    navigator.vibrate?.(20)
    setSold(null)
    const doneness = products.get(productId)?.asksDoneness ? DEFAULT_DONENESS : undefined
    const same = draft.lines.find((l) => l.productId === productId && l.optionIds.length === 0 && l.doneness === doneness && l.quantity < 20)
    if (same) return setLine(same.id, { quantity: same.quantity + 1 })
    if (draft.lines.length >= 30) return setError('Esta venda está cheia. Finalize e abra outra.')
    change({ lines: [...draft.lines, { id: crypto.randomUUID(), productId, optionIds: [], doneness, quantity: 1 }] })
  }

  const finish = async (method: PayMethod | null, separateFrom?: string) => {
    if (busy.current) return
    if (!place) return setError('Escreva para quem é esta venda.')
    if (method === 'cash' && given !== null && given < total) return setError(`O valor recebido é menor que ${formatPrice(total)}.`)
    busy.current = true
    const sent = draft.sent ?? { key: crypto.randomUUID(), method, separateFrom }
    setSimilar(null)
    if (method === 'online') setDraft({ ...draft, sent })
    setSending(true)
    setError('')
    try {
      const answer = await send<SaleResult>(establishmentId, {
        kind: 'sale', separateFrom: sent.separateFrom, key: sent.key, method: sent.method, note: draft.note, spotId: spot?.id ?? null, place, cents: total, handed: draft.handed,
        items: draft.lines.map(({ productId, quantity, optionIds, doneness }) => ({ productId, quantity, optionIds, doneness })),
      })
      if ('similar' in answer) {
        setDraft({ ...draft, sent: null })
        setSimilar(answer.similar)
        return
      }
      if ('error' in answer) {
        setDraft({ ...draft, sent: null })
        setError(ERRORS[answer.error])
      } else if (sent.method === 'online') {
        const checkout = `/e/${establishmentId}/pdv/checkout/${sent.key}`
        let suffix = '?meio=cartao'
        if (draft.onlineKind === 'pix') {
          // O GET nunca cobra. Repetir o POST usa a mesma chave do pedido.
          suffix = '?meio=conferir'
          try {
            const response = await fetch(`${checkout}/pagar`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ kind: 'pix', cents: answer.cents, key: sent.key }), signal: AbortSignal.timeout(45000),
            })
            if (response.ok && (await response.json()).result === 'ok') suffix = ''
          } catch { /* O checkout consulta a tentativa já iniciada. */ }
        }
        setDraft(empty)
        // A navegação completa aplica a CSP do formulário de cartão só no checkout.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.assign(checkout + suffix)
        return
      } else {
        setPaper(null)
        setSold({
          key: sent.key, number: answer.number, place, note: draft.note, subtotal, service, total,
          time: new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Bahia' }).format(new Date()),
          method: METHODS.find(([m]) => m === sent.method)?.[1] ?? null, received: sent.method === 'cash' ? given : null,
          lines: draft.lines.map((l) => ({ name: products.get(l.productId)?.name ?? '', details: details(l), quantity: l.quantity, cents: unit(l) * l.quantity })),
        })
        setDraft(empty)
        setReceived('')
      }
      router.refresh()
    } catch {
      setDraft({ ...draft, sent })
    } finally {
      busy.current = false
      setSending(false)
    }
  }
  const details = (line: Line) =>
    [line.doneness, ...(products.get(line.productId)?.options.filter((o) => line.optionIds.includes(o.id)).map((o) => o.name) ?? [])].filter(Boolean).join(', ')

  // Imprime depois que o papel já está na página. Ele fica lá: no celular o navegador ainda lê a página depois desta chamada.
  useEffect(() => { if (paper) window.print() }, [paper])

  const chip = (on: boolean) => `min-h-12 shrink-0 rounded-full border px-5 font-semibold transition active:scale-95 disabled:opacity-60 ${on ? 'border-brand bg-brand text-white shadow-card' : 'border-line bg-white hover:bg-brand-soft'}`
  const shown = view.menu.filter((c) => !category || c.id === category)
    .flatMap((c) => c.products).filter((p) => plain(p.name).includes(plain(query)))

  if (!view.menu.length) return <Empty title="Nada para vender ainda"><p>Os itens disponíveis no Cardápio aparecem aqui na hora.</p></Empty>

  return (
    <>
      {!table && !!view.checkouts?.length && (
        <details className="card print:hidden">
          <summary className="font-bold">Meus checkouts em aberto ({view.checkouts.length})</summary>
          {view.checkouts.map((sale) => (
            <a key={sale.key} className="flex min-h-12 items-center justify-between gap-2 border-t border-line text-brand"
              href={`/e/${establishmentId}/pdv/checkout/${sale.key}`}>
              <span>Pedido {sale.number} · {sale.place}</span><strong>{formatPrice(sale.cents)} →</strong>
            </a>
          ))}
        </details>
      )}
      <div className="grid items-start gap-5 lg:grid-cols-[1fr_24rem] print:hidden">
        <section aria-label="Produtos" className="space-y-4">
          <label className="flex items-center gap-3 rounded-control border border-field bg-white px-4 focus-within:outline-3 focus-within:outline-brand-deep">
            <Icon name="search" className="size-5 text-muted" />
            <input className="min-h-12 w-full outline-none" type="search" aria-label="Buscar produto" placeholder="Buscar produto…" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <div className="flex gap-2 overflow-x-auto pb-1 md:flex-wrap">
            <button type="button" className={chip(!category)} aria-pressed={!category} onClick={() => setCategory(null)}>Todos</button>
            {view.menu.map((c) => <button key={c.id} type="button" className={chip(category === c.id)} aria-pressed={category === c.id} onClick={() => setCategory(c.id)}><CategoryName category={c} /></button>)}
          </div>
          {shown.length === 0 && <p className="text-muted">Nenhum produto com esse nome.</p>}
          <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
            {shown.map((p) => {
              const inSale = draft.lines.reduce((t, l) => (l.productId === p.id ? t + l.quantity : t), 0)
              return (
                <li key={p.id}>
                  <button
                    type="button" disabled={locked} aria-label={`${table ? 'Adicionar' : 'Vender'} ${p.name}`} onClick={() => add(p.id)}
                    className={`relative flex h-full w-full flex-col overflow-hidden rounded-card border bg-white text-left shadow-card transition active:scale-[0.97] disabled:opacity-60 ${inSale ? 'border-2 border-brand' : 'border-line hover:shadow-raised'}`}
                  >
                    <span className="flex aspect-4/3 w-full items-center justify-center bg-canvas">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {p.image ? <img src={`/imagem/${p.image}`} alt="" loading="lazy" className="size-full object-cover" /> : <Icon name={p.station === 'bar' ? 'bar' : 'menu'} className="size-9 text-field" />}
                    </span>
                    {inSale > 0 && <span className="absolute top-2 right-2 flex size-9 items-center justify-center rounded-full bg-brand font-bold text-white shadow-raised">{inSale}</span>}
                    <span className="flex flex-1 flex-col justify-between gap-1 p-3">
                      <span className="leading-tight font-semibold break-words">{p.name}</span>
                      <span className="font-bold text-price">{formatPrice(p.priceCents)}</span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>

        <section id="venda" aria-label={table ? 'Pedido' : 'Venda'} className="card scroll-mt-24 space-y-4 shadow-raised lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto">
          <h2 className="text-2xl font-bold">{table ? 'Pedido' : 'Venda'}</h2>
          {sold && (
            <div className="space-y-3">
              <Notice good message={sold.method ? `Venda ${sold.number} registrada: ${formatPrice(sold.total)} em ${sold.method.toLowerCase()}.` : `Pedido ${sold.number} lançado na comanda de ${sold.place}.`} />
              {canRequest && (request?.key === sold.key ? (
                <p role="status">{request.sent ? 'Cancelamento solicitado à gestão.' : 'Solicitação indisponível. Confira a situação em Pedidos.'}</p>
              ) : (
                <ReasonButton establishmentId={establishmentId} question={`Solicitar cancelamento da venda ${sold.number}?`}
                  body={{ kind: 'request-sale-cancel', est: establishmentId, id: sold.key, byKey: true }}
                  warning="A gestão vai analisar. A solicitação não cancela a venda nem estorna o pagamento."
                  onResult={(result) => { if (result === 'ok' || result === 'stale') setRequest({ key: sold.key, sent: result === 'ok' }) }}>
                  Solicitar cancelamento
                </ReasonButton>
              ))}
              {sold.received !== null && sold.received > sold.total && <p className="rounded-control bg-warn-soft p-4 text-2xl font-bold text-warn">Troco: {formatPrice(sold.received - sold.total)}</p>}
              {table ? <Link href={`/e/${establishmentId}/mesas`} className={buttonClass()}>Voltar às mesas</Link> : (
                <div className="grid grid-cols-2 gap-2">
                  <Button type="button" variant="secondary" className="px-2!" onClick={() => setPaper({ kind: 'receipt' })}><Icon name="print" className="size-5" />Recibo</Button>
                  <Button type="button" variant="secondary" className="px-2!" onClick={() => setPaper({ kind: 'ticket' })}><Icon name="print" className="size-5" />Comanda</Button>
                </div>
              )}
            </div>
          )}
          {draft.lines.length === 0 ? <p className="text-muted">Toque nos produtos para começar.</p> : (
            <>
              <fieldset disabled={locked} className="min-w-0 space-y-4">
                <ul className="divide-y divide-line border-y border-line">
                  {draft.lines.map((line) => {
                    const product = products.get(line.productId)
                    const name = product?.name ?? 'Item indisponível'
                    return (
                      <li key={line.id} className="space-y-2 py-3">
                        <p className="flex justify-between gap-3 font-semibold"><span className="min-w-0 break-words">{name}</span><span>{formatPrice(unit(line) * line.quantity)}</span></p>
                        {product?.asksDoneness && (
                          <div role="group" aria-label={`Ponto de ${name}`} className="flex flex-wrap gap-2">
                            {DONENESS.map((point) => <button key={point} type="button" className={`${chip(line.doneness === point)} px-3! text-base`} aria-pressed={line.doneness === point} onClick={() => setLine(line.id, { doneness: point })}>{point}</button>)}
                          </div>
                        )}
                        {product && product.options.length > 0 && (
                          <div role="group" aria-label={`Adicionais de ${name}`} className="flex flex-wrap gap-2">
                            {product.options.map((o) => {
                              const on = line.optionIds.includes(o.id)
                              return <button key={o.id} type="button" className={`${chip(on)} px-3! text-base`} aria-pressed={on} onClick={() => setLine(line.id, { optionIds: on ? line.optionIds.filter((x) => x !== o.id) : [...line.optionIds, o.id] })}>{o.name} + {formatPrice(o.priceCents)}</button>
                            })}
                          </div>
                        )}
                        <div className="flex items-center gap-2">
                          <Button type="button" variant="secondary" className="w-14! shrink-0 px-0! text-xl" aria-label={`Tirar um ${name}`} onClick={() => setLine(line.id, { quantity: line.quantity - 1 })}>−</Button>
                          <span className="w-8 text-center text-xl font-bold">{line.quantity}</span>
                          <Button type="button" variant="secondary" className="w-14! shrink-0 px-0! text-xl" aria-label={`Mais um ${name}`} disabled={line.quantity >= 20} onClick={() => setLine(line.id, { quantity: line.quantity + 1 })}>+</Button>
                          <button type="button" aria-label={`Remover ${name}`} className="ml-auto flex size-12 items-center justify-center rounded-control text-price hover:bg-warn-soft" onClick={() => setLine(line.id, { quantity: 0 })}><Icon name="trash" /></button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
                {!table && (
                  <Select label="Para quem" value={draft.to} onChange={(e) => change({ to: e.target.value })}>
                    <option value="balcao">Balcão</option>
                    <option value="viagem">Viagem</option>
                    <option value="outro">Outra identificação</option>
                    {[...new Set(view.spots.map((s) => s.sector))].map((sector) => (
                      <optgroup key={sector} label={sector}>
                        {view.spots.filter((s) => s.sector === sector).map((s) => <option key={s.id} value={s.id}>{s.name}, {STATUS[s.status]}</option>)}
                      </optgroup>
                    ))}
                  </Select>
                )}
                {draft.to === 'outro' && <Field label="Identificação" placeholder="Ex.: Ana, de chapéu" maxLength={40} value={draft.other} onChange={(e) => change({ other: e.target.value })} />}
                <Field label="Observação (opcional)" maxLength={200} value={draft.note} onChange={(e) => change({ note: e.target.value })} />
                {!table && draft.method !== 'online' && <Toggle label="Entregue na hora" on={draft.handed} onChange={(handed) => change({ handed })} />}
                {draft.method !== 'online' && <p className="text-base text-muted">{draft.handed ? 'Não vai para a cozinha nem para o bar.' : 'Vai direto para o preparo, sem esperar confirmação.'}</p>}

                <div className="space-y-1 border-t border-line pt-3">
                  {service > 0 && <>
                    <p className="flex justify-between"><span>Pedidos</span><span>{formatPrice(subtotal)}</span></p>
                    <p className="flex justify-between"><span>Taxa de serviço ({view.servicePercent}%)</span><span>{formatPrice(service)}</span></p>
                  </>}
                  <p className="flex items-baseline justify-between font-bold"><span>Total</span><span className="text-3xl">{formatPrice(total)}</span></p>
                </div>

                {paying && (
                  <div role="group" aria-label="Forma de pagamento" className="grid grid-cols-2 gap-2">
                    {view.online && <>
                      <span className="col-span-2 font-semibold">Mercado Pago</span>
                      {(['pix', 'card'] as const).map((kind) => {
                        const on = draft.method === 'online' && draft.onlineKind === kind
                        return <Button key={kind} type="button" variant={on ? 'primary' : 'secondary'} aria-pressed={on}
                          onClick={() => change({ method: 'online', onlineKind: kind, handed: false })}>
                          {kind === 'pix' ? 'Pix' : 'Cartão online'}
                        </Button>
                      })}
                    </>}
                    <span className="col-span-2 font-semibold">Recebimento manual</span>
                    {METHODS.filter(([method]) => !view.online || method !== 'pix').map(([method, name]) => (
                      <Button key={method} type="button" className={view.online && method === 'cash' ? 'col-span-2' : 'px-2!'}
                        variant={draft.method === method ? 'primary' : 'secondary'} aria-pressed={draft.method === method}
                        onClick={() => change({ method, onlineKind: undefined })}>{name}</Button>
                    ))}
                    <span className="col-span-2 text-center text-sm text-muted">Crédito e débito na maquininha</span>
                  </div>
                )}
                {paying && draft.method === 'online' && (
                  <p className="text-base text-muted">O pedido vai para preparo. Aguarde a confirmação do Mercado Pago antes de entregar.</p>
                )}
                {paying && draft.method === 'cash' && (
                  <div className="space-y-2">
                    <Field label="Valor recebido" placeholder={inputPrice(total)} {...CASH_INPUT} value={received} onChange={(e) => setReceived(e.target.value)} />
                    <div role="group" aria-label="Valores prontos" className="flex flex-wrap gap-2">
                      {billsFor(total).map((cents) => <button key={cents} type="button" className={`${chip(given === cents)} px-3!`} aria-pressed={given === cents} onClick={() => setReceived(inputPrice(cents))}>{cents === total ? 'Certo' : formatPrice(cents)}</button>)}
                    </div>
                    {given !== null && given > total && <p className="rounded-control bg-warn-soft p-3 text-xl font-bold text-warn">Troco: {formatPrice(given - total)}</p>}
                  </div>
                )}
                {paying && (draft.method === 'pix' || draft.method === 'credit' || draft.method === 'debit') && (
                  <p className="text-base text-muted">Confira o {draft.method === 'pix' ? 'Pix no seu banco' : 'pagamento na maquininha'} antes de finalizar. O sistema só registra.</p>
                )}
              </fieldset>

              {!table && spot && <Verifying key={spot.id} establishmentId={establishmentId} spot={spot.name} online={spot} level={view.level} />}
              {!table && spot && spot.refundDue > 0 && (
                <RefundBalance cents={spot.refundDue}>
                  <p>Já estava na conta da mesa e não está somado a esta venda.</p>
                  {manager
                    ? <p><Link href={`/e/${establishmentId}/comandas`} className="font-bold underline">Receber ou liberar com pendência em Comandas</Link></p>
                    : <p>Para receber ou liberar este saldo, chame o dono ou gerente.</p>}
                </RefundBalance>
              )}
              {error && <p role="alert" className="font-semibold text-price">{error}</p>}
              {missing && <p role="alert" className="font-semibold text-price">Um item saiu do cardápio. Tire da venda para continuar.</p>}
              {similar ? (
                <div className="space-y-3 rounded-control bg-warn-soft p-4">
                  <p role="alert" className="font-semibold">Já existe um checkout em aberto de {formatPrice(similar.cents)} para {similar.place}. É a mesma venda?</p>
                  <a href={`/e/${establishmentId}/pdv/checkout/${similar.key}`} className={buttonClass()}>Retomar pedido #{similar.number}</a>
                  <Button type="button" variant="secondary" disabled={sending || missing || !paying}
                    onClick={() => void finish(draft.method, similar.key)}>É outra venda, registrar separadamente</Button>
                </div>
              ) : draft.sent && !sending ? (
                <div className="space-y-2">
                  <Notice message={`Sem resposta. Toque em Tentar de novo: ${table ? 'o pedido não é enviado' : 'a venda não é registrada'} duas vezes.`} />
                  <Button type="button" onClick={() => void finish(draft.sent!.method)}>Tentar de novo</Button>
                  <Button
                    type="button" variant="secondary"
                    onClick={() => { if (window.confirm(table ? 'O pedido pode ter chegado. Confira em Pedidos antes de lançar de novo. Limpar mesmo assim?' : 'A venda pode ter sido registrada. Confira em Pedidos antes de vender de novo. Limpar mesmo assim?')) setDraft(empty) }}
                  >Limpar e conferir em Pedidos</Button>
                </div>
              ) : (
                <div className="space-y-2 bg-white lg:sticky lg:-bottom-5 lg:-mx-5 lg:-mb-5 lg:border-t lg:border-line lg:px-5 lg:py-4">
                  {paying ? (
                    <Button type="button" variant="good" disabled={sending || missing || !draft.method || (draft.method === 'pix' && !!view.online) || (draft.method === 'online' && (!view.online || total <= 0))} onClick={() => void finish(draft.method)}>
                      {sending ? (draft.onlineKind === 'pix' && draft.method === 'online' ? 'Gerando Pix…' : 'Registrando…') : draft.method === 'online' ? `${draft.onlineKind === 'pix' ? 'Gerar Pix' : 'Abrir cartão'} ${formatPrice(total)}` : draft.method ? `Finalizar ${formatPrice(total)}` : 'Escolha a forma de pagamento'}
                    </Button>
                  ) : !table && <p className="font-semibold text-warn">Caixa fechado: abra o caixa para receber.</p>}
                  {spot && (
                    <Button type="button" variant={table ? 'good' : 'secondary'} disabled={sending || missing} onClick={() => void finish(null)}>
                      {!table ? 'Lançar na comanda' : sending ? 'Enviando…' : 'Enviar pedido'}
                    </Button>
                  )}
                  {table && !spot && <p role="alert" className="font-semibold text-price">{ERRORS.gone}</p>}
                </div>
              )}
            </>
          )}
        </section>
      </div>
      {count > 0 && (
        <a href="#venda" className="fixed inset-x-4 bottom-20 z-10 mx-auto flex min-h-14 max-w-md items-center justify-between rounded-full bg-brand-deep px-6 font-bold text-white shadow-pop lg:hidden print:hidden">
          <span>{table ? 'Ver pedido' : 'Ver venda'} ({count})</span><span>{formatPrice(total)}</span>
        </a>
      )}
      {paper && sold && <Paper kind={paper.kind} sold={sold} establishment={establishment} />}
    </>
  )
}
