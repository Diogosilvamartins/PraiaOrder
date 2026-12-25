import Link from 'next/link'
import { redirect } from 'next/navigation'
import { requireUser } from '@/auth/session'
import { Button, Page } from '@/components/ui'
import { isPlatformAdmin, myEstablishments } from '@/features/team/queries'
import { logout } from './entrar/actions'

export default async function Home() {
  const user = await requireUser()
  const [places, admin] = await Promise.all([myEstablishments(user.id), isPlatformAdmin(user.id)])
  if (admin && places.length === 0) redirect('/plataforma')
  return (
    <Page title="Seus estabelecimentos">
      <ul className="space-y-3">
        {places.map((p) => (
          <li key={p.id}>
            <Link className="block min-h-12 rounded-lg border-2 border-black p-3 font-bold" href={`/e/${p.id}`}>
              {p.name}{p.status === 'suspended' ? ' (suspenso)' : ''}
            </Link>
          </li>
        ))}
      </ul>
      {places.length === 0 && <p>Sua conta ainda não está ligada a um estabelecimento.</p>}
      {admin && <Link className="underline" href="/plataforma">Painel da plataforma</Link>}
      <Link className="block underline" href="/senha">Trocar minha senha</Link>
      <form action={logout}><Button variant="secondary">Sair</Button></form>
    </Page>
  )
}
