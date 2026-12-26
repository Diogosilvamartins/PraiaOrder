'use client'
import { useState } from 'react'
import { Field, Select } from '@/components/ui'
import { formatUnitCost, inputUnitCost, UNITS } from '@/features/menu/pricing'
import { CASH_INPUT, parseCash } from '@/features/money'
import { AMOUNT_INPUT, parseAmount, unitCost, type StockItem } from '@/features/stock/level'

const plain = (value: number) => String(value).replace('.', ',')

export function ItemFields({ item }: { item?: StockItem }) {
  const [unit, setUnit] = useState<StockItem['unit']>(item?.unit ?? 'kg')
  return (
    <>
      <Field label="Insumo" name="name" maxLength={80} placeholder="Ex.: Peixe" defaultValue={item?.name} required />
      <div className="grid grid-cols-2 items-end gap-3">
        <Select label="Unidade" name="unit" value={unit} onChange={(e) => setUnit(e.target.value as StockItem['unit'])}>
          {Object.entries(UNITS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
        <Field label={`Custo por ${UNITS[unit]}`} name="cost" placeholder="32,00" inputMode="decimal" pattern="\s*\d{1,5}([.,]\d{1,4})?\s*" title="Digite como 32,00." defaultValue={item && inputUnitCost(item.cost_cents)} required />
        {!item && <Field label={`Tem agora (${UNITS[unit]})`} name="stock" placeholder="Opcional" {...AMOUNT_INPUT} />}
        <Field label={`Avisar com (${UNITS[unit]})`} name="min" placeholder="Opcional" defaultValue={item?.min ? plain(item.min) : undefined} {...AMOUNT_INPUT} />
        <div className={item ? '' : 'col-span-2'}><Field label="Validade" name="expires" type="date" defaultValue={item?.expires ?? undefined} /></div>
      </div>
      {item && unit !== item.unit && <p className="font-semibold text-warn">Trocar a unidade não converte o saldo nem as receitas. Confira os dois depois.</p>}
    </>
  )
}

export function PurchaseFields({ item }: { item: StockItem }) {
  const [amount, setAmount] = useState('')
  const [paid, setPaid] = useState('')
  const cost = unitCost(paid.trim() ? parseCash(paid) : null, parseAmount(amount))
  return (
    <>
      <div className="grid grid-cols-2 items-end gap-3">
        <Field label={`Comprou (${UNITS[item.unit]})`} name="amount" placeholder="5" value={amount} onChange={(e) => setAmount(e.target.value)} {...AMOUNT_INPUT} required />
        <Field label="Pagou no total" name="paid" placeholder="Opcional" value={paid} onChange={(e) => setPaid(e.target.value)} {...CASH_INPUT} />
      </div>
      <p className="text-muted">
        {cost === null ? `Custo atual: ${formatUnitCost(item.cost_cents)}/${UNITS[item.unit]}. Diga quanto pagou para atualizar.`
          : `Novo custo: ${formatUnitCost(cost)}/${UNITS[item.unit]}. Os pratos que usam este insumo são recalculados.`}
      </p>
      <Field label="Validade nova" name="expires" type="date" />
    </>
  )
}
