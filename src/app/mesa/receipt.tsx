'use client'
import { Button } from '@/components/ui'
import type { Receipt } from '@/features/customer/session'
import { formatPrice } from '@/features/money'

const METHOD = { cash: 'Dinheiro', pix: 'Pix', card: 'Cartão', credit: 'Cartão de crédito', debit: 'Cartão de débito' }
const phone = (v: string) => v.replace(/^55(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3')
const cnpj = (v: string) => v.replace(/^(.{2})(.{3})(.{3})(.{4})(.{2})$/, '$1.$2.$3/$4-$5')

/** O cupom da conta paga. "Salvar ou imprimir" usa a tela de impressão do celular, que também gera PDF. */
export function ReceiptCard({ receipt }: { receipt: Receipt }) {
  const row = (label: string, value: string, strong = false) => (
    <div className={`flex justify-between gap-3 ${strong ? 'text-xl font-bold' : ''}`}><dt>{label}</dt><dd className="text-right">{value}</dd></div>
  )
  return (
    <section aria-label="Cupom" className="card space-y-3 print:shadow-none">
      <header className="text-center">
        <h2 className="text-xl font-bold">{receipt.name}</h2>
        {receipt.legalName && <p>{receipt.legalName}</p>}
        {receipt.cnpj && <p>CNPJ {cnpj(receipt.cnpj)}</p>}
        {receipt.address && <p>{receipt.address}</p>}
        {receipt.whatsapp && <p>WhatsApp {phone(receipt.whatsapp)}</p>}
      </header>
      <dl className="space-y-1 border-t border-dashed border-field pt-3">
        {row('Data', receipt.at)}
        {row('Mesa', receipt.spot)}
        {receipt.customer && row('Cliente', receipt.customer)}
        {receipt.orders.length > 0 && row(receipt.orders.length > 1 ? 'Pedidos' : 'Pedido', receipt.orders.join(', '))}
      </dl>
      <ul aria-label="Itens" className="space-y-1 border-t border-dashed border-field pt-3">
        {receipt.lines.map((line, i) => (
          <li key={i} className="flex justify-between gap-3"><span className="min-w-0 break-words">{line.quantity}x {line.name}</span><span>{formatPrice(line.cents)}</span></li>
        ))}
      </ul>
      <dl className="space-y-1 border-t border-dashed border-field pt-3">
        {receipt.service > 0 && <>
          {row('Pedidos', formatPrice(receipt.subtotal))}
          {row('Taxa de serviço', formatPrice(receipt.service))}
        </>}
        {row('Total', formatPrice(receipt.total), true)}
        {receipt.payments.map((p, i) => (
          <div key={i} className="space-y-1">
            {row(`Pago em ${METHOD[p.method]}`, formatPrice(p.cents))}
            {p.received !== null && p.received > p.cents && row('Troco', formatPrice(p.received - p.cents))}
          </div>
        ))}
      </dl>
      <p className="border-t border-dashed border-field pt-3 text-center font-semibold">Documento não fiscal</p>
      <Button type="button" className="print:hidden" onClick={() => window.print()}>Salvar ou imprimir</Button>
    </section>
  )
}
