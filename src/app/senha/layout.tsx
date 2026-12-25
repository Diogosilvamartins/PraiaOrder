import type { ReactNode } from 'react'
import { requireUser } from '@/auth/session'
import { Panel } from '@/components/panel'
import { accountNav } from '@/features/panel/nav'

export default async function AccountLayout({ children }: { children: ReactNode }) {
  const user = await requireUser()
  return <Panel subtitle="Sua conta" items={await accountNav(user.id)}>{children}</Panel>
}
