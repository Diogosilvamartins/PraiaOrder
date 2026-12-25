import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { createAccount, deleteAccount, setPassword } from '@/auth/admin'
import { canAssign, ROLES, type MemberRole } from '@/auth/permissions'
import { parsePassword, parseUsername } from '@/auth/username'
import { withUser } from '@/db/with-user'

// `actorId` vem sempre de requireUser(). Todo o resto é entrada do navegador e é validado aqui.
// As funções de `auth/admin` ignoram o RLS, então a permissão é conferida no banco ANTES de usá-las.

type Failure = { ok: false; error: 'forbidden' | 'invalid' | 'taken' | 'failed' }
const fail = (error: Failure['error']): Failure => ({ ok: false, error })

const uuid = z.uuid()
const role = z.enum(ROLES)
const establishmentName = z.string().trim().min(1).max(80)

async function roleOf(actorId: string, establishmentId: string): Promise<MemberRole | null> {
  const [row] = await withUser(actorId, (tx) => tx.execute(sql`select private.role_in(${establishmentId}) as role`))
  return (row.role as MemberRole | null) ?? null
}

export async function createStaff(input: {
  actorId: string; establishmentId: string; username: string; password: string; role: string
}): Promise<{ ok: true; userId: string } | Failure> {
  const username = parseUsername(input.username)
  const password = parsePassword(input.password, username ?? undefined)
  const target = role.safeParse(input.role)
  if (!username || !password || !target.success || !uuid.safeParse(input.establishmentId).success) return fail('invalid')

  const actorRole = await roleOf(input.actorId, input.establishmentId)
  if (!canAssign(actorRole, target.data)) return fail('forbidden')

  const account = await createAccount(username, password)
  if (typeof account === 'string') return fail(account)
  const userId = account.id
  try {
    await withUser(input.actorId, (tx) => tx.execute(sql`
      select public.add_staff(${input.establishmentId}, ${userId}, ${target.data})`))
  } catch (error) {
    await deleteAccount(userId)
    console.error('Falha ao vincular funcionário', error)
    return fail('failed')
  }
  return { ok: true, userId }
}

type Target = { actorId: string; establishmentId: string; userId: string }

async function canManage({ actorId, establishmentId, userId }: Target): Promise<boolean> {
  const [row] = await withUser(actorId, (tx) =>
    tx.execute(sql`select private.can_manage_account(${userId}, ${establishmentId}) as ok`))
  return row.ok === true
}

export async function resetStaffPassword(input: Target & { password: string }): Promise<{ ok: true } | Failure> {
  const password = parsePassword(input.password)
  if (!password || !uuid.safeParse(input.userId).success || !uuid.safeParse(input.establishmentId).success) return fail('invalid')
  if (!(await canManage(input))) return fail('forbidden')
  const [profile] = await withUser(input.actorId, (tx) =>
    tx.execute(sql`select username from public.profiles where user_id = ${input.userId}`))
  if (!parsePassword(password, profile?.username as string | undefined)) return fail('invalid')

  if (!(await setPassword(input.userId, password))) return fail('failed')
  await withUser(input.actorId, (tx) =>
    tx.execute(sql`select public.log_password_reset(${input.establishmentId}, ${input.userId})`))
  return { ok: true }
}

export async function removeStaff(input: Target): Promise<{ ok: true } | Failure> {
  if (!uuid.safeParse(input.userId).success || !uuid.safeParse(input.establishmentId).success) return fail('invalid')

  // Decidido antes de apagar o vínculo: depois disso não há mais como saber se a conta era só daqui.
  const onlyHere = await canManage(input)
  const result = await withUser(input.actorId, (tx) => tx.execute(sql`
    delete from public.memberships where establishment_id = ${input.establishmentId} and user_id = ${input.userId}`))
  // O RLS só apaga quem a pessoa pode gerenciar: dono e, para o gerente, outro gerente ficam de fora.
  if (result.count === 0) return fail('forbidden')
  if (onlyHere) await deleteAccount(input.userId)
  return { ok: true }
}

/** A política no banco confere a função de antes e a nova: ninguém promove acima do que pode criar. */
export async function changeStaffRole(input: Target & { role: string }): Promise<{ ok: true } | Failure> {
  const target = role.safeParse(input.role)
  if (!target.success || !uuid.safeParse(input.userId).success || !uuid.safeParse(input.establishmentId).success) return fail('invalid')
  const actorRole = await roleOf(input.actorId, input.establishmentId)
  if (!canAssign(actorRole, target.data)) return fail('forbidden')
  const result = await withUser(input.actorId, (tx) => tx.execute(sql`
    update public.memberships set role = ${target.data} where establishment_id = ${input.establishmentId} and user_id = ${input.userId}`))
  return result.count === 1 ? { ok: true } : fail('forbidden')
}

export async function createEstablishmentWithOwner(input: {
  actorId: string; name: string; username: string; password: string
}): Promise<{ ok: true; establishmentId: string } | Failure> {
  const name = establishmentName.safeParse(input.name)
  const username = parseUsername(input.username)
  const password = parsePassword(input.password, username ?? undefined)
  if (!name.success || !username || !password) return fail('invalid')

  const [check] = await withUser(input.actorId, (tx) => tx.execute(sql`select private.is_platform_admin() as ok`))
  if (check.ok !== true) return fail('forbidden')

  const account = await createAccount(username, password)
  if (typeof account === 'string') return fail(account)
  const ownerId = account.id
  try {
    const [row] = await withUser(input.actorId, (tx) =>
      tx.execute(sql`select public.create_establishment(${name.data}, ${ownerId}) as id`))
    return { ok: true, establishmentId: row.id as string }
  } catch (error) {
    await deleteAccount(ownerId)
    console.error('Falha ao criar estabelecimento', error)
    return fail('failed')
  }
}
