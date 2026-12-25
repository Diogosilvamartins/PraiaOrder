'use server'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { passwordMatches } from '@/auth/admin'
import { auth } from '@/auth/server'
import { requireUser } from '@/auth/session'
import { changeOwnPassword } from '@/features/auth/change-password'

export async function changePassword(form: FormData) {
  const user = await requireUser()
  const requestHeaders = await headers()
  const result = await changeOwnPassword(
    { userId: user.id, current: form.get('current'), next: form.get('next') },
    {
      verify: async (_, password) => ((await passwordMatches(user.id, password)) ? 'ok' : 'invalid'),
      update: async (currentPassword, newPassword) => {
        try {
          // Derruba as outras sessões e renova a atual.
          await auth().api.changePassword({
            body: { currentPassword, newPassword, revokeOtherSessions: true }, headers: requestHeaders,
          })
          return true
        } catch (error) {
          console.error('Falha ao trocar a senha', error)
          return false
        }
      },
    },
  )
  redirect(`/senha?m=${result}`)
}
