import { formatPrice } from '@/features/money'

export type Sold = {
  number: number; place: string; time: string; note: string; method: string | null
  lines: { name: string; details: string; quantity: number; cents: number }[]
  subtotal: number; service: number; total: number; received: number | null
}

/** Só existe no papel, na largura da impressora de 80 mm. */
export function Paper({ kind, sold, establishment }: { kind: 'receipt' | 'ticket'; sold: Sold; establishment: string }) {
  return (
    <div className="paper hidden print:block">
      {kind === 'ticket' ? (
        <>
          <p className="text-center text-2xl font-bold">Pedido {sold.number}</p>
          <p className="text-center text-xl font-bold">{sold.place}</p>
          <p className="text-center">{sold.time}</p>
          <hr />
          {sold.lines.map((line, i) => <p key={i} className="text-lg font-bold">{line.quantity}x {line.name}{line.details && <span className="block font-normal">{line.details}</span>}</p>)}
          {sold.note && <><hr /><p className="font-bold">Observação: {sold.note}</p></>}
        </>
      ) : (
        <>
          <p className="text-center text-lg font-bold">{establishment}</p>
          <p className="text-center">Pedido {sold.number}, {sold.place}</p>
          <p className="text-center">{sold.time}</p>
          <hr />
          {sold.lines.map((line, i) => (
            <p key={i} className="flex justify-between gap-2"><span>{line.quantity}x {line.name}{line.details && <span className="block">{line.details}</span>}</span><span>{formatPrice(line.cents)}</span></p>
          ))}
          <hr />
          {sold.service > 0 && <>
            <p className="flex justify-between"><span>Pedidos</span><span>{formatPrice(sold.subtotal)}</span></p>
            <p className="flex justify-between"><span>Taxa de serviço</span><span>{formatPrice(sold.service)}</span></p>
          </>}
          <p className="flex justify-between text-lg font-bold"><span>Total</span><span>{formatPrice(sold.total)}</span></p>
          <p className="flex justify-between"><span>{sold.method ? 'Pago em' : 'Situação'}</span><span>{sold.method ?? 'Na comanda'}</span></p>
          {sold.received !== null && sold.received > sold.total && <>
            <p className="flex justify-between"><span>Recebido</span><span>{formatPrice(sold.received)}</span></p>
            <p className="flex justify-between"><span>Troco</span><span>{formatPrice(sold.received - sold.total)}</span></p>
          </>}
          <hr />
          <p className="text-center">Documento não fiscal</p>
        </>
      )}
    </div>
  )
}
