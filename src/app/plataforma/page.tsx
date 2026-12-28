import { sql } from 'drizzle-orm'
import { notFound } from 'next/navigation'
import { requireUser } from '@/auth/session'
import { ConfirmButton } from '@/components/confirm-button'
import { PanelPage } from '@/components/panel'
import { Badge, Button, Field, Notice } from '@/components/ui'
import { withUser } from '@/db/with-user'
import { fullDay, today } from '@/features/day'
import { LEVEL_CONDITIONS, MESSAGES, PROTECTION_LEVELS, type ProtectionLevel } from '@/features/messages'
import { isPlatformAdmin } from '@/features/team/queries'
import { createPlace, markFee, setPaymentLevel, setStatus } from './actions'

/** O que `public.payment_level_status` devolve. */
type Protection = {
  level: ProtectionLevel; next: ProtectionLevel | null; missing: string[]; confirm: Confirmation[]; overReserved: number
}
/** O que `public.platform_payment_health` devolve: só contagens, idades, o agendador e os avisos. */
type Health = {
  webhook: { rejects: { window: string; count: number; atLeast: boolean }[]; unmatched: number }
  scheduler: {
    ok: boolean; everyMinutes: number; limitMinutes: number; lastOkAt: string | null; failures: number; remaining: number
    lastRun: { startedAt: string; finishedAt: string | null; seconds: number | null; result: 'ok' | 'failed' | 'expired' | null } | null
  }
  places: Pending[]
}
type Pending = { id: string; unresolved: number; oldestMinutes: number; manual: number; late: number }
type Confirmation = 'published' | 'inventory' | 'over_reserved'

const CONFIRMATIONS: Record<Confirmation, string> = {
  published: 'A versão publicada já tem a proteção',
  inventory: 'O inventário de cobranças antigas foi conferido',
  over_reserved: 'A lista de comandas com valor acima do total foi conferida com o dono',
}

const RUN_RESULTS = { ok: 'concluída', failed: 'com falha', expired: 'não terminou' }
const moment = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'America/Bahia',
})
const LEVELS = Object.keys(PROTECTION_LEVELS) as ProtectionLevel[]
const conditions = (codes: string[]) => codes.map((code) => LEVEL_CONDITIONS[code] ?? code)

function Level({ id, q, protection: { level, next, missing, confirm, overReserved } }: { id: string; q: string; protection: Protection }) {
  const lower = LEVELS.slice(0, LEVELS.indexOf(level))
  const hidden = <><input type="hidden" name="id" value={id} /><input type="hidden" name="q" value={q} /></>
  return (
    <div className="space-y-2 border-t border-line pt-2">
      <p>Proteção: <strong>{PROTECTION_LEVELS[level]}</strong></p>
      {level === 'online' && (
        <p className="rounded-control bg-warn-soft p-3 text-warn">No nível online, a equipe ainda pode receber valor reservado, e o cliente pode pagar 2 vezes.</p>
      )}
      {overReserved > 0 && <p className="font-semibold text-warn">Comandas com pago + reservado acima do total: {overReserved}</p>}
      {missing.length > 0 && (
        <div className="text-muted">
          <p>Falta para subir:</p>
          <ul className="list-disc pl-5">{conditions(missing).map((text) => <li key={text}>{text}</li>)}</ul>
        </div>
      )}
      {next && (
        <details>
          <summary className="cursor-pointer py-2 font-bold">Ligar o nível {next}</summary>
          <form action={setPaymentLevel} className="space-y-3">
            {hidden}
            {next === 'completa' && <p className="text-warn">No nível completa, o caixa, o PDV e as entregas deixam de receber o valor reservado.</p>}
            {confirm.map((value) => (
              <label key={value} className="flex items-center gap-3">
                <input type="checkbox" name="confirm" value={value} className="size-7 shrink-0 accent-brand" required />{CONFIRMATIONS[value]}
              </label>
            ))}
            <Button name="level" value={next}>Subir para {next}</Button>
          </form>
        </details>
      )}
      {lower.length > 0 && (
        <form action={setPaymentLevel} className="flex flex-wrap gap-2">
          {hidden}
          {lower.map((to) => (
            <ConfirmButton key={to} name="level" value={to} variant="secondary"
              confirm={to === 'desligada' ? 'Desligar a proteção contra cobrança duplicada deste estabelecimento?' : `Descer a proteção para o nível ${to}?`}>
              {to === 'desligada' ? 'Desligar a proteção' : `Descer para ${to}`}
            </ConfirmButton>
          ))}
        </form>
      )}
    </div>
  )
}

/** Contagens da plataforma toda: nenhum valor, id ou estabelecimento. */
function Notices({ webhook: { rejects, unmatched } }: { webhook: Health['webhook'] }) {
  return (
    <section aria-labelledby="notices" className="card space-y-2">
      <h2 id="notices" className="font-display text-xl font-bold">Avisos do Mercado Pago</h2>
      <p>Autênticos sem cobrança correspondente: {unmatched}.</p>
      {rejects.length === 0 ? <p className="text-muted">Nenhum aviso recusado nas últimas 24 h.</p> : (
        <div>
          <p>Recusados nas últimas 24 h, por janela de 1 h:</p>
          <ul className="list-disc pl-5">
            {rejects.map((r) => <li key={r.window}>{moment.format(new Date(r.window))}: {r.count}{r.atLeast && ' ou mais'}</li>)}
          </ul>
        </div>
      )}
    </section>
  )
}

function Charges({ pending }: { pending?: Pending }) {
  if (!pending) return null
  return (
    <p className="text-muted">
      Cobranças sem resultado: {pending.unresolved}, a mais antiga há {pending.oldestMinutes} min. Para resolver: {pending.manual}. Sem consulta no prazo: {pending.late}.
    </p>
  )
}

export default async function Platform({ searchParams }: { searchParams: Promise<{ m?: string; q?: string; missing?: string }> }) {
  const user = await requireUser()
  if (!(await isPlatformAdmin(user.id))) notFound()
  const { m, q: typed, missing } = await searchParams
  const q = (typed ?? '').trim().slice(0, 80)
  const now = today()
  // A busca é pelo pedaço do nome, sem os curingas do LIKE.
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`
  const [places, [counts], [health]] = await withUser(user.id, async (tx) => [
    Array.from(await tx.execute(sql`
      select e.id, e.name, e.status, to_char(b.paid_until, 'YYYY-MM-DD') as paid_until,
        public.payment_level_status(e.id) as protection
      from public.establishments e left join public.billing b on b.establishment_id = e.id
      where e.name ilike ${like}
      order by coalesce(b.paid_until < ${now}::date, false) desc, e.name limit 200`)) as
      { id: string; name: string; status: 'active' | 'suspended'; paid_until: string | null; protection: Protection }[],
    Array.from(await tx.execute(sql`
      select count(*)::integer as total, count(*) filter (where b.paid_until < ${now}::date)::integer as overdue,
        count(*) filter (where b.paid_until >= ${now}::date)::integer as paid
      from public.establishments e left join public.billing b on b.establishment_id = e.id`)) as { total: number; overdue: number; paid: number }[],
    Array.from(await tx.execute(sql`select public.platform_payment_health() as health`)) as { health: Health }[],
  ] as const)
  const { scheduler } = health.health
  const { lastRun } = scheduler
  const pending = new Map(health.health.places.map((p) => [p.id, p]))
  const refused = m === 'level' ? `Nível não alterado. ${conditions((missing ?? '').split(',').filter((code) => Object.hasOwn(LEVEL_CONDITIONS, code))).join(' ')}` : undefined
  return (
    <PanelPage title="Plataforma" subtitle="Estabelecimentos" narrow>
      <Notice message={refused ?? (m ? MESSAGES[m] : undefined)} good={m === 'ok'} />
      <form action={createPlace} className="card space-y-4">
        <Field label="Nome do estabelecimento" name="name" maxLength={80} required />
        <Field label="Usuário do dono" name="username" autoCapitalize="none" autoComplete="off" required />
        <Field label="Senha do dono" name="password" type="password" autoComplete="new-password" minLength={10} required />
        <Button>Criar estabelecimento</Button>
      </form>
      <dl className="grid grid-cols-3 gap-3">
        {([['Total', counts.total, ''], ['Em dia', counts.paid, 'text-good'], ['Atrasados', counts.overdue, counts.overdue ? 'text-price' : '']] as const).map(([label, value, tone]) => (
          <div key={label} className="card p-4!"><dt className="text-base break-words text-muted">{label}</dt><dd className={`font-display text-3xl font-bold ${tone}`}>{value}</dd></div>
        ))}
      </dl>
      <section aria-labelledby="protection" className="card space-y-2">
        <h2 id="protection" className="font-display text-xl font-bold">Proteção contra cobrança duplicada</h2>
        <p className="font-semibold text-warn">Avaliação controlada, ainda não pronta para produção.</p>
        <p>Última execução do agendador: {!lastRun ? 'nenhuma registrada' : `${moment.format(new Date(lastRun.finishedAt ?? lastRun.startedAt))}, ${lastRun.result ? RUN_RESULTS[lastRun.result] : 'sem resultado ainda'}`}.</p>
        {!scheduler.ok && <p className="font-semibold text-price">Falha do agendador: nenhuma execução concluída nos últimos {scheduler.limitMinutes} minutos.</p>}
        <p className="text-muted">
          Frequência de {scheduler.everyMinutes} min. Última com sucesso: {scheduler.lastOkAt ? moment.format(new Date(scheduler.lastOkAt)) : 'nenhuma'}.
          {lastRun?.seconds != null && ` Duração da última: ${lastRun.seconds} s.`} Falhas em 24 h: {scheduler.failures}. Pendências para a próxima: {scheduler.remaining}.
        </p>
      </section>
      <Notices webhook={health.health.webhook} />
      <form action="/plataforma" className="space-y-3">
        <Field label="Buscar pelo nome" name="q" type="search" defaultValue={q} maxLength={80} />
        <Button variant="secondary">Buscar</Button>
      </form>
      {places.length === 0 && <p className="card text-center text-muted">Nenhum estabelecimento encontrado.</p>}
      <ul className="grid gap-4 sm:grid-cols-2">
        {places.map((p) => (
          <li key={p.id} data-testid={`place-${p.name}`} className="card space-y-2">
            <p className="flex items-center justify-between gap-3"><strong className="min-w-0 truncate">{p.name}</strong><Badge tone={p.status === 'active' ? 'good' : 'warn'}>{p.status === 'active' ? 'Ativo' : 'Suspenso'}</Badge></p>
            <p className={p.paid_until && p.paid_until < now ? 'font-semibold text-price' : p.paid_until ? 'font-semibold text-good' : 'text-muted'}>
              {!p.paid_until ? 'Sem mensalidade registrada' : p.paid_until < now ? `Mensalidade atrasada desde ${fullDay(p.paid_until)}` : `Mensalidade paga até ${fullDay(p.paid_until)}`}
            </p>
            <Level id={p.id} q={q} protection={p.protection} />
            <Charges pending={pending.get(p.id)} />
            <form action={markFee} className="flex flex-wrap gap-2">
              <input type="hidden" name="id" value={p.id} /><input type="hidden" name="q" value={q} />
              <Button name="change" value="1">Recebi 1 mês</Button>
              {p.paid_until && <Button name="change" value="-1" variant="secondary">Desfazer</Button>}
            </form>
            <form action={setStatus}>
              <input type="hidden" name="id" value={p.id} />
              <input type="hidden" name="status" value={p.status === 'active' ? 'suspended' : 'active'} />
              <Button variant="secondary">{p.status === 'active' ? 'Suspender' : 'Reativar'}</Button>
            </form>
          </li>
        ))}
      </ul>
    </PanelPage>
  )
}
