import 'server-only'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { authAdmin } from '@/auth/admin'
import { canAssign, ROLES, type MemberRole } from '@/auth/permissions'
import { parsePassword, parseUsername, usernameToEmail } from '@/auth/username'
import { withUser } from '@/db/with-user'

// `actorId` vem sempre de requireUser(). Todo o resto é entrada do navegador e é validado aqui.
// A chave de serviço ignora o RLS, então a permissão é conferida no banco ANTES de usá-la.

type Failure = { ok: false; error: 'forbidden' | 'invalid' | 'taken' | 'failed' }
const fail = (error: Failure['error']): Failure => ({ ok: false, error })

const uuid = z.uuid()
const role = z.enum(ROLES)
const establishmentName = z.string().trim().min(1).max(80)

async function roleOf(actorId: string, establishmentId: string): Promise<MemberRole | null> {
  const [row] = await withUser(actorId, (tx) => tx.execute(sql`select private.role_in(${establishmentId}) as role`))
  return (row.role as MemberRole | null) ?? null
}

async function createAccount(username: string, password: string): Promise<string | Failure> {
  const { data, error } = await authAdmin().createUser({
    email: usernameToEmail(username), password, email_confirm: true,
  })
  if (!error) return data.user.id
  return fail(error.code === 'email_exists' ? 'taken' : 'failed')
}

async function deleteAccount(userId: string): Promise<void> {
  const { error } = await authAdmin().deleteUser(userId)
  if (error) console.error('Conta sem vínculo não pôde ser apagada', { userId, code: error.code })
}

export async function createStaff(input: {
  actorId: string; establishmentId: string; username: string; password: string; role: string
}): Promise<{ ok: true; userId: string } | Failure> {
  const username = parseUsername(input.username)
  const password = parsePassword(input.password, username ?? undefined)
  const target = role.safeParse(input.role)
  if (!username || !password || !target.success || !uuid.safeParse(input.establishmentId).success) return fail('invalid')

  const actorRole = await roleOf(input.actorId, input.establishmentId)
  if (!actorRole || !canAssign(actorRole, target.data)) return fail('forbidden')

  const userId = await createAccount(username, password)
  if (typeof userId !== 'string') return userId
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

  const { error } = await authAdmin().updateUserById(input.userId, { password })
  if (error) return fail('failed')
  await withUser(input.actorId, (tx) =>
    tx.execute(sql`select public.log_password_reset(${input.establishmentId}, ${input.userId})`))
  return { ok: true }
}

export async function removeStaff(input: Target): Promise<{ ok: true } | Failure> {
  if (!uuid.safeParse(input.userId).success || !uuid.safeParse(input.establishmentId).success) return fail('invalid')
  if ((await roleOf(input.actorId, input.establishmentId)) !== 'owner') return fail('forbidden')

  // Decidido antes de apagar o vínculo: depois disso não há mais como saber se a conta era só daqui.
  const onlyHere = await canManage(input)
  const result = await withUser(input.actorId, (tx) => tx.execute(sql`
    delete from public.memberships
    where establishment_id = ${input.establishmentId} and user_id = ${input.userId} and role <> 'owner'`))
  if (result.count === 0) return fail('forbidden')
  if (onlyHere) await deleteAccount(input.userId)
  return { ok: true }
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

  const ownerId = await createAccount(username, password)
  if (typeof ownerId !== 'string') return ownerId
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
