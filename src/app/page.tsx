import Link from 'next/link'
import { redirect } from 'next/navigation'
import type { MemberRole } from '@/auth/permissions'
import { requireUser } from '@/auth/session'
import { Panel, PanelPage } from '@/components/panel'
import { accountNav } from '@/features/panel/nav'
import { isPlatformAdmin, memberContext, myEstablishments } from '@/features/team/queries'

const FIRST_SCREEN: Partial<Record<MemberRole, string>> = { waiter: '/pedidos', cashier: '/comandas', kitchen: '/pedidos', bar: '/pedidos' }

export default async function Home() {
  const user = await requireUser()
  const [places, admin] = await Promise.all([myEstablishments(user.id), isPlatformAdmin(user.id)])
  if (admin && places.length === 0) redirect('/plataforma')
  // Quem trabalha em um lugar só cai direto na tela do próprio serviço.
  const [only] = places
  if (!admin && places.length === 1 && only.status === 'active') {
    const { role } = await memberContext(user.id, only.id)
    redirect(`/e/${only.id}${(role && FIRST_SCREEN[role]) ?? ''}`)
  }
  return (
    <Panel subtitle="Sua conta" items={await accountNav(user.id)}>
      <PanelPage title="Seus estabelecimentos">
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {places.map((p) => (
            <li key={p.id}>
              <Link className="card card-link block font-display text-2xl font-bold" href={`/e/${p.id}`}>
                {p.name}{p.status === 'suspended' ? ' (suspenso)' : ''}
              </Link>
            </li>
          ))}
        </ul>
        {places.length === 0 && <p>Sua conta ainda não está ligada a um estabelecimento.</p>}
      </PanelPage>
    </Panel>
  )
}
