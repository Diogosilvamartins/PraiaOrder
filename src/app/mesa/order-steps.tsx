const STEPS = ['Recebido', 'Preparando', 'Pronto', 'Entregue']
const AT: Record<string, number> = { pending: 0, approved: 0, preparing: 1, ready: 2, delivered: 3 }

/** Por onde o pedido já passou. A situação por escrito fica no topo do pedido; isto é só o desenho. */
export function OrderSteps({ status }: { status: string }) {
  const at = AT[status]
  if (at === undefined) return null
  return (
    <ol aria-hidden="true" className="grid grid-cols-4 gap-1">
      {STEPS.map((step, i) => (
        <li key={step} className={`text-center text-sm ${i === at ? 'font-bold text-brand-deep' : 'text-muted'}`}>
          <span className={`mb-1 block h-2 rounded-full ${i <= at ? 'bg-brand' : 'bg-line'}`} />{step}
        </li>
      ))}
    </ol>
  )
}
