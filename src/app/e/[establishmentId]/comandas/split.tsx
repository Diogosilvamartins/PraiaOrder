'use client'
import { useState } from 'react'
import { Badge, Button, Field } from '@/components/ui'
import { useAct } from '@/components/use-act'
import { formatPrice, inputPrice, parsePrice, PRICE_INPUT } from '@/features/money'
import type { Tab, TabPerson } from '@/features/service/staff'

const chip = (on: boolean) => `min-h-12 rounded-full border px-4 font-semibold disabled:opacity-60 ${on ? 'border-brand bg-brand text-white' : 'border-field bg-white'}`

/** Divisão da conta por pessoa: tudo de uma vez, ou item a item. */
export function Split({ establishmentId, tab }: { establishmentId: string; tab: Tab }) {
  const { send, busy, error } = useAct(establishmentId)
  const [chosen, setChosen] = useState(() => tab.people.filter((p) => p.cents > 0).map((p) => p.id))
  const [editing, setEditing] = useState<string | null>(null)
  const locked = tab.locked || busy
  const nameOf = (id: string) => tab.people.find((p) => p.id === id)?.name ?? 'Cliente'
  const toggle = (id: string) => setChosen((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]))

  return (
    <div className="space-y-5">
      {tab.locked && <p className="rounded-control bg-warn-soft p-4 font-semibold text-warn">Já há pagamento nesta comanda. A divisão não muda mais.</p>}
      <ul aria-label="Quanto cada um paga" className="card divide-y divide-line">
        {tab.people.filter((p) => p.cents > 0).map((p) => (
          <li key={p.id} className="flex justify-between gap-3 py-2 first:pt-0 last:pb-0"><strong className="break-words">{p.name}</strong><span>{p.due > 0 ? formatPrice(p.due) : 'Pago'}</span></li>
        ))}
      </ul>
      {!tab.locked && (
        <section aria-label="Dividir tudo" className="card space-y-3">
          <p className="font-semibold">Quem divide a conta?</p>
          <div className="flex flex-wrap gap-2">
            {tab.people.map((p) => <button key={p.id} type="button" aria-pressed={chosen.includes(p.id)} disabled={busy} className={chip(chosen.includes(p.id))} onClick={() => toggle(p.id)}>{p.name}</button>)}
          </div>
          <Button type="button" disabled={locked || chosen.length === 0} onClick={() => void send({ kind: 'split', id: tab.id, people: chosen })}>
            {chosen.length === 1 ? `${nameOf(chosen[0])} paga tudo` : `Dividir por igual entre ${chosen.length}`}
          </Button>
          <Button type="button" variant="secondary" disabled={locked} onClick={() => void send({ kind: 'split', id: tab.id, people: [] })}>Cada um paga o que pediu</Button>
        </section>
      )}
      {error && <p role="alert" className="font-semibold text-price">{error}</p>}
      <section aria-label="Item por item" className="space-y-3">
        <h3 className="text-xl font-bold">Item por item</h3>
        <ul className="space-y-3">
          {tab.items.filter((item) => item.id).map((item) => (
            <li key={item.id} className="card space-y-2 p-4!">
              <p className="flex justify-between gap-3"><strong>{item.quantity}x {item.name}</strong><span>{formatPrice(item.cents)}</span></p>
              <div className="flex flex-wrap items-center justify-between gap-2">
                {item.shares!.length ? <span>{item.shares!.map((s) => `${nameOf(s.id)} ${formatPrice(s.cents)}`).join(', ')}</span> : <Badge tone="warn">Sem responsável</Badge>}
                {!tab.locked && editing !== item.id && <button type="button" aria-label={`Mudar quem paga ${item.name}`} className="min-h-12 font-bold text-brand underline" onClick={() => setEditing(item.id!)}>Mudar</button>}
              </div>
              {!tab.locked && editing === item.id && (
                <ItemShares item={item} people={tab.people} busy={busy} close={() => setEditing(null)}
                  save={async (shares) => { if (await send({ kind: 'split-item', id: item.id!, shares }) === 'ok') setEditing(null) }} />
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

/** Marca quem paga. Valor em branco divide por igual o que sobra. */
function ItemShares({ item, people, busy, save, close }: {
  item: Tab['items'][number]; people: TabPerson[]; busy: boolean; close: () => void; save: (shares: { id: string; cents: number | null }[]) => void
}) {
  const [picked, setPicked] = useState<Record<string, string>>(() => Object.fromEntries(item.shares!.map((s) => [s.id, s.fixed ? inputPrice(s.cents) : ''])))
  const shares = Object.entries(picked).map(([id, text]) => ({ id, cents: text.trim() ? parsePrice(text) : null, wrong: !!text.trim() && parsePrice(text) === null }))
  const fixed = shares.reduce((t, s) => t + (s.cents ?? 0), 0)
  const open = shares.filter((s) => s.cents === null).length
  const right = shares.length > 0 && !shares.some((s) => s.wrong) && (open > 0 ? fixed <= item.cents : fixed === item.cents)
  const toggle = (id: string) => setPicked((now) => {
    const next = { ...now }
    if (id in next) delete next[id]
    else next[id] = ''
    return next
  })
  return (
    <div className="space-y-3 border-t border-line pt-3">
      <div className="flex flex-wrap gap-2">
        {people.map((p) => <button key={p.id} type="button" aria-pressed={p.id in picked} className={chip(p.id in picked)} onClick={() => toggle(p.id)}>{p.name}</button>)}
      </div>
      {shares.length > 1 && (
        <details open={fixed > 0}>
          <summary className="flex min-h-12 cursor-pointer items-center font-bold text-brand">Valores diferentes</summary>
          <div className="space-y-2">
            {people.filter((p) => p.id in picked).map((p) => <Field key={p.id} label={`${p.name} paga (em branco, divide o resto)`} value={picked[p.id]} onChange={(e) => setPicked({ ...picked, [p.id]: e.target.value })} {...PRICE_INPUT} />)}
          </div>
        </details>
      )}
      {!right && <p role="alert" className="font-semibold text-price">{shares.length ? `Os valores precisam somar ${formatPrice(item.cents)}.` : 'Marque pelo menos uma pessoa.'}</p>}
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant="secondary" onClick={close}>Voltar</Button>
        <Button type="button" disabled={!right || busy} onClick={() => save(shares.map(({ id, cents }) => ({ id, cents })))}>Salvar</Button>
      </div>
    </div>
  )
}
