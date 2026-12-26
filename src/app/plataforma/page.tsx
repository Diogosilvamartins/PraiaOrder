import { sql } from 'drizzle-orm'
import { notFound } from 'next/navigation'
import { requireUser } from '@/auth/session'
import { PanelPage } from '@/components/panel'
import { Badge, Button, Field, Notice } from '@/components/ui'
import { withUser } from '@/db/with-user'
import { fullDay, today } from '@/features/day'
import { MESSAGES } from '@/features/messages'
import { isPlatformAdmin } from '@/features/team/queries'
import { createPlace, markFee, setStatus } from './actions'

export default async function Platform({ searchParams }: { searchParams: Promise<{ m?: string; q?: string }> }) {
  const user = await requireUser()
  if (!(await isPlatformAdmin(user.id))) notFound()
  const { m, q: typed } = await searchParams
  const q = (typed ?? '').trim().slice(0, 80)
  const now = today()
  // A busca é pelo pedaço do nome, sem os curingas do LIKE.
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`
  const [places, [counts]] = await withUser(user.id, async (tx) => [
    Array.from(await tx.execute(sql`
      select e.id, e.name, e.status, to_char(b.paid_until, 'YYYY-MM-DD') as paid_until
      from public.establishments e left join public.billing b on b.establishment_id = e.id
      where e.name ilike ${like}
      order by coalesce(b.paid_until < ${now}::date, false) desc, e.name limit 200`)) as
      { id: string; name: string; status: 'active' | 'suspended'; paid_until: string | null }[],
    Array.from(await tx.execute(sql`
      select count(*)::integer as total, count(*) filter (where b.paid_until < ${now}::date)::integer as overdue,
        count(*) filter (where b.paid_until >= ${now}::date)::integer as paid
      from public.establishments e left join public.billing b on b.establishment_id = e.id`)) as { total: number; overdue: number; paid: number }[],
  ] as const)
  return (
    <PanelPage title="Plataforma" subtitle="Estabelecimentos" narrow>
      <Notice message={m ? MESSAGES[m] : undefined} good={m === 'ok'} />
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
