import Link from 'next/link'
import { can, ROLE_LABELS } from '@/auth/permissions'
import { requireUser } from '@/auth/session'
import { Notice, Page } from '@/components/ui'
import { memberContext } from '@/features/team/queries'

export default async function Establishment({ params }: { params: Promise<{ establishmentId: string }> }) {
  const user = await requireUser()
  const place = await memberContext(user.id, (await params).establishmentId)
  const link = 'block min-h-12 rounded-lg border-2 border-black p-3 font-bold'
  return (
    <Page title={place.name}>
      {place.status === 'suspended'
        ? <Notice message="Este estabelecimento está suspenso. Fale com a plataforma." />
        : <p>Seu perfil: <strong>{place.role ? ROLE_LABELS[place.role] : ''}</strong></p>}
      {place.status === 'active' && <Link className={link} href={`/e/${place.id}/pedidos`}>Pedidos</Link>}
      {can(place.role, 'menu.manage') && <Link className={link} href={`/e/${place.id}/cardapio`}>Cardápio</Link>}
      {can(place.role, 'spots.manage') && <Link className={link} href={`/e/${place.id}/mesas`}>Mesas e guarda-sóis</Link>}
      {can(place.role, 'team.manage') && <Link className={link} href={`/e/${place.id}/equipe`}>Equipe</Link>}
      {can(place.role, 'settings.update') && <Link className={link} href={`/e/${place.id}/configuracoes`}>Configurações</Link>}
      <Link className="underline" href="/">Voltar</Link>
    </Page>
  )
}
