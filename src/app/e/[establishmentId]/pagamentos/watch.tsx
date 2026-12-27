import { formatPrice } from '@/features/money'
import type { Watch } from '@/features/online-payment/resolve'

/** A idade de um registro, na maior unidade inteira. */
export const age = (minutes: number) => {
  if (minutes < 60) return `há ${minutes} min`
  if (minutes < 24 * 60) return `há ${Math.floor(minutes / 60)} h`
  const days = Math.floor(minutes / (24 * 60))
  return days === 1 ? 'há 1 dia' : `há ${days} dias`
}

/** Só leitura: baixa, recebimento e devolução ainda não são registrados aqui. */
export function WatchLists({ debts, over }: Pick<Watch, 'debts' | 'over'>) {
  return (
    <div className="mt-8 space-y-8">
      <section aria-labelledby="debts" className="space-y-3">
        <h2 id="debts" className="text-2xl font-bold">Pendências abertas</h2>
        {debts.length === 0 ? <p className="text-muted">Nenhuma pendência aberta.</p> : (
          <ul className="space-y-4">
            {debts.map((debt) => (
              <li key={debt.tabId} className="card space-y-2">
                <p className="flex flex-wrap justify-between gap-2"><span className="font-bold">{debt.spot}, {age(debt.minutes)}</span><strong>{formatPrice(debt.cents)}</strong></p>
                <p className="text-base">{debt.reason}{debt.by ? `, por ${debt.by}` : ''}. Evidência: {debt.evidence}.</p>
                {debt.charges > 0 && <p className="text-base text-muted">Ainda há pagamento online em verificação nesta comanda.</p>}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="over" className="space-y-3">
        <h2 id="over" className="text-2xl font-bold">Pagas acima do total</h2>
        {over.length === 0 ? <p className="text-muted">Nenhuma comanda paga acima do total.</p> : (
          <ul className="space-y-4">
            {over.map((item) => (
              <li key={item.tabId} className="card flex flex-wrap justify-between gap-2">
                <span className="font-bold">{item.spot}, {age(item.minutes)}</span><strong>{formatPrice(item.cents)} a mais</strong>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
