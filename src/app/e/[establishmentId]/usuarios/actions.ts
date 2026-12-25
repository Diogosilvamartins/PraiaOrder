'use server'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { requireUser } from '@/auth/session'
import { changeStaffRole, createStaff, removeStaff, resetStaffPassword } from '@/features/team/accounts'

// Toda ação refaz a autenticação; a autorização é conferida dentro de features/team.
const text = (form: FormData, key: string) => String(form.get(key) ?? '')

function back(establishmentId: string, result: { ok: true } | { ok: false; error: string }): never {
  const id = z.uuid().safeParse(establishmentId).success ? establishmentId : ''
  redirect(id ? `/e/${id}/usuarios?m=${result.ok ? 'ok' : result.error}` : '/')
}

export async function create(form: FormData) {
  const user = await requireUser()
  const establishmentId = text(form, 'establishmentId')
  back(establishmentId, await createStaff({
    actorId: user.id, establishmentId,
    username: text(form, 'username'), password: text(form, 'password'), role: text(form, 'role'),
  }))
}

export async function resetPassword(form: FormData) {
  const user = await requireUser()
  const establishmentId = text(form, 'establishmentId')
  back(establishmentId, await resetStaffPassword({
    actorId: user.id, establishmentId, userId: text(form, 'userId'), password: text(form, 'password'),
  }))
}

export async function changeRole(form: FormData) {
  const user = await requireUser()
  const establishmentId = text(form, 'establishmentId')
  back(establishmentId, await changeStaffRole({ actorId: user.id, establishmentId, userId: text(form, 'userId'), role: text(form, 'role') }))
}

export async function remove(form: FormData) {
  const user = await requireUser()
  const establishmentId = text(form, 'establishmentId')
  back(establishmentId, await removeStaff({ actorId: user.id, establishmentId, userId: text(form, 'userId') }))
}
