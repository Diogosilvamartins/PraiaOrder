import Link from 'next/link'
import { Button, Badge, Field } from '@/components/ui'
import { fullDay, today } from '@/features/day'
import { formatPercent } from '@/features/menu/pricing'
import { formatPrice } from '@/features/money'
import { Bars, Legend, RevenueChart } from './chart'
import { columnsOf, periodOf, PERIODS, totals } from './period'
import { ProfitList } from './profit'
import { salesReport } from './report'
import type { MoneyReport, Report } from './types'

export type ReportQuery = { relatorio?: string; periodo?: string; de?: string; ate?: string }
const VIEWS = { vendas: 'Vendas', lucro: 'Lucratividade', garcons: 'Garçons' }
const METHODS: Record<string, string> = {
  cash: 'Dinheiro', pix: 'Pix', credit: 'Crédito', debit: 'Débito', card: 'Cartão', online_pix: 'Pix pelo celular', online_card: 'Cartão pelo celular',
}

function Numbers({ rows }: { rows: [string, string, string?][] }) {
  return (
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-3">
      {rows.map(([label, value, tone]) => <div key={label} className="card p-4!"><dt className="text-base text-muted">{label}</dt><dd className={`text-xl font-bold ${tone ?? ''}`}>{value}</dd></div>)}
    </dl>
  )
}

function Sales({ report, period }: { report: Report; period: { from: string; to: string } }) {
  const all = totals(report.days)
  const columns = columnsOf(report.days, period)
  return (
    <>
      <Numbers rows={[
        ['Receita', formatPrice(all.revenue)], ['Custo (CMV)', formatPrice(all.cost)], ['Lucro', formatPrice(all.profit), all.profit < 0 ? 'text-price' : 'text-good'],
        ['Margem', all.margin === null ? '—' : formatPercent(all.margin)], ['Pedidos', String(report.orders)], ['Ticket médio', formatPrice(report.orders ? all.revenue / report.orders : 0)],
      ]} />
      <div className="grid gap-5 lg:grid-cols-2">
        <section className="card space-y-4 lg:col-span-2">
          <h3 className="text-xl font-bold">Receita, custo e lucro</h3>
          <RevenueChart key={`${period.from}${period.to}`} columns={columns} />
          <details>
            <summary className="flex min-h-12 items-center font-semibold">Ver em tabela</summary>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-base tabular-nums">
                <thead><tr className="border-b border-line text-muted">{['Dia', 'Pedidos', 'Receita', 'Custo', 'Lucro'].map((h, i) => <th key={h} className={`p-2 ${i ? '' : 'text-left'}`}>{h}</th>)}</tr></thead>
                <tbody>
                  {columns.filter((c) => c.orders > 0).map((c) => (
                    <tr key={c.key} className="border-b border-line"><th className="p-2 text-left font-semibold whitespace-nowrap">{c.label}</th><td className="p-2">{c.orders}</td>
                      {[c.revenue, c.cost, c.revenue - c.cost].map((v, i) => <td key={i} className="p-2 whitespace-nowrap">{formatPrice(v)}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </section>
        <section className="card space-y-4">
          <h3 className="text-xl font-bold">Recebido por forma de pagamento</h3>
          {report.payments.length ? <Bars rows={report.payments.map((p) => ({ name: METHODS[p.method] ?? p.method, cents: p.cents }))} /> : <p className="text-muted">Nenhum pagamento no período.</p>}
          <p className="text-base text-muted">Pela hora do pagamento, com a taxa de serviço e a de entrega.</p>
        </section>
        <section className="card space-y-4">
          <h3 className="text-xl font-bold">Por categoria</h3>
          <Bars rows={report.categories.map((c) => ({ name: c.name, cents: c.revenue, cost: c.cost }))} />
          <Legend />
        </section>
      </div>
    </>
  )
}

/** Valor conhecido e, à parte, o que o Mercado Pago avisou sem confirmar quanto: não entra em conta nenhuma. */
const unconfirmed = (cents: number, unknown: number) =>
  !unknown ? formatPrice(cents) : cents ? `${formatPrice(cents)} + ${unknown} a conferir` : 'a conferir'

/** Cada coisa na sua linha, separada do recebido; prejuízo e cortesia nunca se somam. */
function Money({ money }: { money: MoneyReport }) {
  const check = money.disputedToCheck
  if ([...Object.values(money).filter((v) => typeof v === 'number'), check.cents, check.unknown].every((v) => v === 0)) return null
  const rows: [keyof MoneyReport, string, string, string?][] = [
    ['gross', 'Recebido bruto', formatPrice(money.gross), 'Pela data do pagamento, inclusive o recuperado.'],
    ['returned', 'Devolvido', unconfirmed(money.returned, money.returnedToCheck), 'Na data do estorno ou da devolução.'],
    ['net', 'Recebido líquido', formatPrice(money.net), 'Bruto menos devolvido.'],
    ['disputed', 'Em contestação', formatPrice(money.disputed), 'Sem resultado: ainda não é perda.'],
    ['disputedToCheck', 'Contestação a conferir', unconfirmed(check.cents, check.unknown), 'Confira no Mercado Pago. Não conta como perda.'],
    ['excess', 'Excedente em aberto', formatPrice(money.excess), 'Pago a mais, sem desfecho. Não é venda.'],
    ['destined', 'Destinado com autorização', formatPrice(money.destined), 'Não é venda nem entra na comissão.'],
    ['pending', 'Pendente', formatPrice(money.pending), 'Ainda a receber das pendências abertas no período.'],
    ['loss', 'Prejuízo', formatPrice(money.loss), 'Baixado no período.'],
    ['recoveredLoss', 'Prejuízo recuperado', formatPrice(money.recoveredLoss), 'Recebido no período de baixas como prejuízo.'],
    ['lossNet', 'Prejuízo líquido', formatPrice(money.lossNet), 'Baixado no período e não recuperado até o fim dele.'],
    ['courtesy', 'Cortesia', formatPrice(money.courtesy), 'Baixada no período.'],
    ['recoveredCourtesy', 'Cortesia recuperada', formatPrice(money.recoveredCourtesy), 'Recebido no período de baixas como cortesia.'],
    ['courtesyNet', 'Cortesia líquida', formatPrice(money.courtesyNet), 'Baixada no período e não recuperada até o fim dele.'],
  ]
  return (
    <section aria-labelledby="money-title" className="card space-y-2">
      <h3 id="money-title" className="text-xl font-bold">Dinheiro do período</h3>
      <dl className="divide-y divide-line">
        {rows.map(([key, label, value, hint]) => (
          <div key={key} data-testid={`money-${key}`} className="flex items-start justify-between gap-3 py-3">
            <dt className="min-w-0 font-semibold">{label}<span className="block text-base font-normal text-muted">{hint}</span></dt>
            <dd className="text-right font-bold whitespace-nowrap tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function Profit({ report }: { report: Report }) {
  const all = totals(report.products)
  const missing = report.products.filter((p) => !p.complete).length
  return (
    <>
      <Numbers rows={[['Faturamento bruto', formatPrice(all.revenue)], ['Custo dos insumos', formatPrice(all.cost)], ['Lucro bruto', formatPrice(all.profit), all.profit < 0 ? 'text-price' : 'text-good']]} />
      {missing > 0 && (
        <p className="rounded-control border border-warn bg-warn-soft p-4 font-semibold text-warn">
          {missing === 1 ? '1 produto vendido não tem custo lançado' : `${missing} produtos vendidos não têm custo lançado`}. O lucro aparece maior do que é.
        </p>
      )}
      <section className="card space-y-4"><h3 className="text-xl font-bold">Por produto</h3><ProfitList rows={report.products} /></section>
      <p className="text-base text-muted">O custo é o do dia da venda. Se ainda não havia custo lançado, vale o de hoje. Pedidos cancelados não entram.</p>
    </>
  )
}

function Waiters({ report }: { report: Report }) {
  const sum = (pick: (w: Report['waiters'][number]) => number) => report.waiters.reduce((t, w) => t + pick(w), 0)
  const best = report.waiters.find((w) => w.name)
  return (
    <>
      <Numbers rows={[['Atendimentos', String(sum((w) => w.orders))], ['Consumo atendido', formatPrice(sum((w) => w.cents))], ['Taxa de serviço recebida', formatPrice(sum((w) => w.received))],
        ...(report.commissionPercent > 0 ? [[`Comissão (${formatPercent(report.commissionPercent)})`, formatPrice(sum((w) => w.commission))] as [string, string]] : [])]} />
      <section className="card space-y-2">
        <h3 className="text-xl font-bold">Por garçom</h3>
        {report.waiters.length === 0 && <p className="text-muted">Nenhum atendimento no período.</p>}
        <ul className="divide-y divide-line">
          {report.waiters.map((w) => (
            <li key={w.name ?? ''} data-testid={`waiter-${w.name ?? 'nenhum'}`} className="space-y-1 py-3">
              <span className="flex items-start justify-between gap-3">
                <strong className="min-w-0 break-words">{w.name ?? 'Sem garçom'} {w === best && <Badge tone="good">Mais atendimentos</Badge>}</strong>
                <span className="text-right whitespace-nowrap">
                  <strong>{formatPrice(w.received)}</strong>
                  {w.commission > 0 && <span className="block text-base font-semibold text-good">Comissão {formatPrice(w.commission)}</span>}
                </span>
              </span>
              <span className="block text-base text-muted">
                {w.orders === 1 ? '1 atendimento' : `${w.orders} atendimentos`}, {formatPrice(w.cents)} de consumo{w.expected > w.received && `. Falta receber ${formatPrice(w.expected - w.received)} de taxa`}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <p className="text-base text-muted">O valor à direita é a taxa de serviço das comandas já pagas. Cada pedido conta para quem confirmou, ou para quem entregou na mesa se o sistema confirmou sozinho. Delivery não entra.{report.commissionPercent > 0 && ' A comissão usa a porcentagem de hoje, sobre o consumo das comandas já pagas, e só vale para quem tem a função Garçom.'}</p>
    </>
  )
}

/** Vendas, lucratividade e garçons no Início. O que está aberto fica no endereço da página. */
export async function Reports({ userId, establishmentId, query }: { userId: string; establishmentId: string; query: ReportQuery }) {
  const now = today()
  const period = periodOf(query, now)
  const view = query.relatorio === 'lucro' || query.relatorio === 'garcons' ? query.relatorio : 'vendas'
  const report = await salesReport(userId, establishmentId, period.from, period.to)
  if (!report) return null
  const href = (relatorio: string, periodo: string) =>
    `/e/${establishmentId}?${new URLSearchParams({ relatorio, periodo, ...(periodo === 'outro' && { de: period.from, ate: period.to }) })}`
  const pill = (on: boolean) => `inline-flex min-h-12 shrink-0 items-center rounded-full border px-5 font-semibold ${on ? 'border-brand bg-brand text-white shadow-card' : 'border-field bg-white hover:bg-brand-soft'}`
  return (
    <section aria-label="Relatórios" className="space-y-5">
      <h2 className="text-2xl font-bold">Relatórios</h2>
      <nav aria-label="Relatório" className="grid grid-cols-3 rounded-control border border-field bg-white p-1">
        {Object.entries(VIEWS).map(([id, label]) => (
          <Link key={id} href={href(id, period.id)} scroll={false} replace aria-current={view === id ? 'page' : undefined}
            className={`flex min-h-12 items-center justify-center rounded-lg px-1 text-base font-bold ${view === id ? 'bg-brand text-white' : ''}`}>{label}</Link>
        ))}
      </nav>
      <nav aria-label="Período" className="flex gap-2 overflow-x-auto pb-1">
        {Object.entries(PERIODS).map(([id, label]) => <Link key={id} href={href(view, id)} scroll={false} replace aria-current={period.id === id ? 'page' : undefined} className={pill(period.id === id)}>{label}</Link>)}
      </nav>
      {period.id === 'outro' && (
        <form action={`/e/${establishmentId}`} className="card grid grid-cols-2 items-end gap-3">
          <input type="hidden" name="relatorio" value={view} /><input type="hidden" name="periodo" value="outro" />
          <Field label="De" name="de" type="date" defaultValue={period.from} max={now} required />
          <Field label="Até" name="ate" type="date" defaultValue={period.to} max={now} required />
          <div className="col-span-2"><Button>Ver período</Button></div>
        </form>
      )}
      <p className="text-muted">{period.from === period.to ? fullDay(period.from) : `De ${fullDay(period.from)} a ${fullDay(period.to)}`}</p>
      {report.orders === 0 && report.payments.length === 0
        ? <p className="card py-10 text-center text-muted">Nenhuma venda neste período.</p>
        : view === 'vendas' ? <Sales report={report} period={period} /> : view === 'lucro' ? <Profit report={report} /> : <Waiters report={report} />}
      {/* Fora da condição acima: um período sem venda ainda pode ter estorno, baixa ou contestação. */}
      {view === 'vendas' && <Money money={report.money} />}
    </section>
  )
}
