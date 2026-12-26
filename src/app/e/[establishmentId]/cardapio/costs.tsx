'use client'
import { useState, type KeyboardEvent } from 'react'
import { Icon } from '@/components/icons'
import { Button, Field, Select } from '@/components/ui'
import {
  formatPercent, formatQuantity, formatUnitCost, lineCents, marginOf, parseQuantity, suggestedPrice, totalCost, UNITS, type CostLine, type Ingredient,
} from '@/features/menu/pricing'
import { formatPrice, parsePrice, PRICE_INPUT } from '@/features/money'

const LEVEL = {
  good: { look: 'bg-good-soft text-good', text: 'dentro da meta' },
  warn: { look: 'bg-warn-soft text-warn', text: 'pouco acima da meta' },
  bad: { look: 'border border-price text-price', text: 'acima da meta' },
}

/** Enter adiciona a linha em vez de salvar o produto. */
const onEnter = (run: () => void) => (event: KeyboardEvent) => {
  if (event.key !== 'Enter') return
  event.preventDefault()
  run()
}

export function Costs({ ingredients, lines, onLines, cmv, onCmv, price, onPrice }: {
  ingredients: Ingredient[]; lines: CostLine[]; onLines: (lines: CostLine[]) => void
  cmv: string; onCmv: (cmv: string) => void; price: number | null; onPrice: (cents: number) => void
}) {
  const [picked, setPicked] = useState('')
  const [quantity, setQuantity] = useState('')
  const [extra, setExtra] = useState('')
  const [amount, setAmount] = useState('')
  const [error, setError] = useState('')
  const target = Number(cmv)
  const total = totalCost(lines, ingredients)
  const suggested = suggestedPrice(total, target)
  const margin = marginOf(price, total, target)
  const unit = ingredients.find((i) => i.id === picked)?.unit

  const addIngredient = () => {
    const value = parseQuantity(quantity)
    if (!picked || !value) return setError('Escolha o insumo e digite a quantidade, como 0,400.')
    const before = lines.find((l) => 'ingredientId' in l && l.ingredientId === picked)
    // O mesmo insumo de novo soma na linha que já existe.
    const sum = Math.round((value + (before && 'quantity' in before ? before.quantity : 0)) * 1000) / 1000
    const line = { ingredientId: picked, quantity: sum }
    onLines(before ? lines.map((l) => (l === before ? line : l)) : [...lines, line])
    setPicked(''); setQuantity(''); setError('')
  }
  const addExtra = () => {
    const cents = parsePrice(amount)
    if (!extra.trim() || !cents) return setError('Digite o nome do custo e o valor, como 1,50.')
    onLines([...lines, { name: extra.trim(), cents }])
    setExtra(''); setAmount(''); setError('')
  }

  return (
    <section aria-label="Custos e Precificação" className="card space-y-5">
      <div>
        <h3 className="flex items-center gap-2 text-xl font-bold"><Icon name="lock" className="size-5" />Custos e Precificação (Uso Interno)</h3>
        <p className="text-base text-muted">Só dono e gerente veem. Nada daqui aparece no cardápio do cliente.</p>
      </div>

      <div className="space-y-3">
        <p className="font-semibold">Insumos do prato</p>
        {lines.length === 0 ? <p className="text-muted">Nenhum insumo ou custo lançado.</p> : (
          <ul className="divide-y divide-line border-y border-line">
            {lines.map((line, i) => {
              const item = 'ingredientId' in line ? ingredients.find((x) => x.id === line.ingredientId) : null
              const name = 'name' in line ? line.name : item?.name ?? 'Insumo'
              return (
                <li key={i} className="flex items-center gap-3 py-1">
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold break-words">{name}</span>
                    <span className="block text-base text-muted">
                      {'quantity' in line && item ? `${formatQuantity(line.quantity)} ${UNITS[item.unit]} a ${formatUnitCost(item.cost_cents)}` : 'Custo avulso'}
                    </span>
                  </span>
                  <strong>{formatPrice(lineCents(line, ingredients))}</strong>
                  <button type="button" aria-label={`Tirar ${name} dos custos`} className="rounded-control p-3 text-price hover:bg-warn-soft" onClick={() => onLines(lines.filter((l) => l !== line))}>
                    <Icon name="trash" className="size-5" />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {ingredients.length > 0 ? (
        <div className="grid grid-cols-2 items-end gap-3">
          <div className="col-span-2">
            <Select label="Insumo cadastrado" value={picked} onChange={(e) => setPicked(e.target.value)}>
              <option value="">Escolha…</option>
              {ingredients.map((i) => <option key={i.id} value={i.id}>{i.name} ({formatUnitCost(i.cost_cents)}/{UNITS[i.unit]})</option>)}
            </Select>
          </div>
          <Field label={unit ? `Qtd. em ${UNITS[unit]}` : 'Qtd.'} placeholder="0,400" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} onKeyDown={onEnter(addIngredient)} />
          <Button type="button" variant="secondary" onClick={addIngredient}>+ Insumo</Button>
        </div>
      ) : <p className="text-base text-muted">Para calcular por quantidade, cadastre seus insumos no botão Insumos, na tela do Cardápio.</p>}

      <div className="grid grid-cols-2 items-end gap-3">
        <div className="col-span-2">
          <Field label="Custo avulso" placeholder="Ex.: Embalagem" maxLength={60} value={extra} onChange={(e) => setExtra(e.target.value)} onKeyDown={onEnter(addExtra)} />
        </div>
        <Field label="Valor" placeholder="1,50" {...PRICE_INPUT} value={amount} onChange={(e) => setAmount(e.target.value)} onKeyDown={onEnter(addExtra)} />
        <Button type="button" variant="secondary" onClick={addExtra}>+ Avulso</Button>
      </div>
      {error && <p role="alert" className="font-semibold text-price">{error}</p>}

      <p className="flex items-center justify-between gap-3 border-t border-line pt-4 font-semibold">Custo Total dos Insumos <strong className="text-2xl">{formatPrice(total)}</strong></p>
      <Field label="CMV Desejado (%)" name="cmv" type="number" inputMode="numeric" min={1} max={100} required value={cmv} onChange={(e) => onCmv(e.target.value)} />
      <div className="space-y-1">
        <Button type="button" disabled={!suggested} onClick={() => suggested && onPrice(suggested)}>Aplicar Preço Sugerido</Button>
        <p className="text-base text-muted">{suggested ? `Sugerido: ${formatPrice(suggested)}` : 'Lance os custos para ver o preço sugerido'}</p>
      </div>

      <dl className="space-y-2">
        <div className={`flex items-center justify-between gap-3 rounded-control px-4 py-3 ${margin ? LEVEL[margin.level].look : 'bg-brand-soft'}`}>
          <dt className="font-semibold">CMV Real</dt>
          <dd className="text-right font-bold">{margin ? `${formatPercent(margin.cmv)}, ${LEVEL[margin.level].text}` : '—'}</dd>
        </div>
        <div className="flex items-center justify-between gap-3 rounded-control bg-brand-soft px-4 py-3">
          <dt className="font-semibold">Lucro Bruto por unidade</dt><dd className="font-bold">{price === null ? '—' : formatPrice(price - total)}</dd>
        </div>
        <div className="flex items-center justify-between gap-3 rounded-control bg-brand-soft px-4 py-3">
          <dt className="font-semibold">Margem de Lucro</dt><dd className="font-bold">{margin ? formatPercent(margin.margin) : '—'}</dd>
        </div>
      </dl>
      <p className="text-base text-muted">Calculado com o Preço de Venda digitado acima. Verde: CMV dentro da meta; amarelo: até 5 pontos acima; vermelho: acima disso.</p>
    </section>
  )
}
