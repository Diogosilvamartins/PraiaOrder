import { formatPrice } from '@/features/money'
import { LEGACY_GROUPS, type LegacyLine } from '@/features/online-payment/legacy-groups'
import type { Watch } from '@/features/online-payment/resolve'

/** A idade de um registro, na maior unidade inteira. */
export const age = (minutes: number) => {
  if (minutes < 60) return `há ${minutes} min`
  if (minutes < 24 * 60) return `há ${Math.floor(minutes / 60)} h`
  const days = Math.floor(minutes / (24 * 60))
  return days === 1 ? 'há 1 dia' : `há ${days} dias`
}

const EXCESS_ORIGINS = { overpaid: '', legacy: ', de antes da atualização', duplicate_order: ', segunda cobrança aprovada' }

/** Só leitura: baixa, recebimento e devolução ainda não são registrados aqui. */
export function WatchLists({ debts, excess, over }: Pick<Watch, 'debts' | 'excess' | 'over'>) {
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
        {excess.length + over.length === 0 ? <p className="text-muted">Nenhuma comanda paga acima do total.</p> : (
          <ul className="space-y-4">
            {excess.map((item) => (
              <li key={item.id} className="card space-y-2">
                <p className="flex flex-wrap justify-between gap-2"><span className="font-bold">{item.spot}, {age(item.minutes)}{EXCESS_ORIGINS[item.origin]}</span><strong>{formatPrice(item.cents)} a mais</strong></p>
                {item.ownerOnly && <p className="text-base text-muted">Só o dono pode registrar a devolução.</p>}
              </li>
            ))}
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

/** Só leitura: o que ficou de antes da correção. Sem nada antigo, não aparece. */
export function LegacyInventory({ lines }: { lines: LegacyLine[] }) {
  if (lines.length === 0) return null
  return (
    <section aria-labelledby="legacy" className="mt-8 space-y-3">
      <h2 id="legacy" className="text-2xl font-bold">Cobranças antigas</h2>
      <p className="text-muted">De antes da atualização dos pagamentos. Nenhuma é apagada nem encerrada pela idade.</p>
      <ul className="card space-y-2">
        {Object.entries(LEGACY_GROUPS).flatMap(([grp, label]) => lines.filter((line) => line.grp === grp).map((line) => (
          <li key={grp} className="flex flex-wrap justify-between gap-2">
            <span>{label}: {line.quantity}</span><strong>{formatPrice(line.cents)}</strong>
          </li>
        )))}
      </ul>
    </section>
  )
}
