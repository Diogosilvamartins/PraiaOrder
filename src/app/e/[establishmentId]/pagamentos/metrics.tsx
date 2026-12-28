import { formatPrice } from '@/features/money'
import type { Metrics, OverReserved } from '@/features/online-payment/resolve'
import { alertText } from '@/features/push/input'

/** Os alertas que se resolvem nesta tela ou pela gestão; os do salão ficam nas telas deles. */
const KINDS = ['resolver', 'legado', 'duplicidade', 'excedente', 'pendencia', 'credito', 'estorno', 'contestacao', 'conferir', 'chave', 'atraso']

const when = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Bahia' })
const age = (minutes: number) => minutes < 60 ? `${minutes} min` : minutes < 1440 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 1440)} dias`

/** Cada condição aberta fica na lista até terminar. */
export function Alerts({ keys }: { keys: string[] }) {
  const open = KINDS.map((kind) => ({ kind, count: keys.filter((key) => key.startsWith(`${kind}:`)).length })).filter((a) => a.count > 0)
  if (open.length === 0) return null
  return (
    <section aria-labelledby="alerts" className="mb-8 space-y-3">
      <h2 id="alerts" className="text-2xl font-bold">Alertas abertos</h2>
      <ul className="space-y-2 rounded-control bg-warn-soft p-3 text-warn">
        {open.map((a) => <li key={a.kind} className="font-semibold">{alertText([`${a.kind}:`])}{a.count > 1 && ` (${a.count})`}</li>)}
      </ul>
    </section>
  )
}

/** A lista a conferir antes de ligar o nível completa: receber mais nestas comandas pode cobrar 2 vezes. */
export function OverReservedTabs({ tabs }: { tabs: OverReserved[] }) {
  if (tabs.length === 0) return null
  return (
    <section aria-labelledby="over-reserved" className="mt-8 space-y-3">
      <h2 id="over-reserved" className="text-2xl font-bold">Pago + reservado acima do total</h2>
      <p className="text-muted">Comandas abertas em que um pagamento online em aberto pode ser pago a mais.</p>
      <ul className="space-y-2">
        {tabs.map((t) => (
          <li key={t.id} className="card space-y-1">
            <p className="flex flex-wrap justify-between gap-2"><strong>{t.spot}</strong><strong className="text-price">{formatPrice(t.over)} acima</strong></p>
            <p className="text-muted">Total {formatPrice(t.total)}, pago {formatPrice(t.paid)}, reservado {formatPrice(t.reserved)}.</p>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function MetricsPanel({ metrics: m, states }: { metrics: Metrics; states: Record<string, string> }) {
  // Uma linha por classe: cortesia, prejuízo, pendência e recuperação nunca se somam.
  const money: [string, number | null, number][] = [
    ['Pendências abertas', m.debts.count, m.debts.cents],
    ['Excedentes abertos', m.excess.count, m.excess.cents],
    ['Prejuízo', m.loss.count, m.loss.cents],
    ['Cortesia', m.courtesy.count, m.courtesy.cents],
    ['Recuperado de prejuízo', null, m.recovery.loss],
    ['Recuperado de cortesia', null, m.recovery.courtesy],
  ]
  return (
    <section aria-labelledby="numbers" className="mt-8 space-y-3">
      <h2 id="numbers" className="text-2xl font-bold">Números da proteção</h2>
      <ul className="card space-y-2">
        {money.map(([label, count, cents]) => (
          <li key={label} className="flex flex-wrap justify-between gap-2">
            <span>{label}{count !== null && `: ${count}`}</span><strong>{formatPrice(cents)}</strong>
          </li>
        ))}
      </ul>
      <ul className="card space-y-2">
        {m.unresolved.length === 0 && <li>Nenhuma cobrança sem resultado.</li>}
        {m.unresolved.map((u) => (
          <li key={u.state} className="flex flex-wrap justify-between gap-2">
            <span>{states[u.state] ?? 'Outra situação'}: {u.count}, a mais antiga há {age(u.oldestMinutes)}</span><strong>{formatPrice(u.cents)}</strong>
          </li>
        ))}
      </ul>
      <ul className="card space-y-2">
        <li>Marcadas para resolver agora: {m.manual.open}</li>
        <li>Resolvidas à mão: {m.manual.resolved}{m.manual.avgMinutes !== null && `, em média em ${age(m.manual.avgMinutes)}`}</li>
        <li>Suspeitas de pagamento em dobro: {m.duplicates}</li>
        <li>Pix cancelados pela gestão: {m.pixCancels.cancelled}</li>
        <li>Cancelamentos sem confirmação: {m.pixCancels.unconfirmed}</li>
        <li>Última consulta com sucesso: {m.queries.lastOkAt ? when.format(new Date(m.queries.lastOkAt)) : 'nenhuma'}</li>
        <li>Consultas que falharam: {m.queries.failures}</li>
      </ul>
    </section>
  )
}
