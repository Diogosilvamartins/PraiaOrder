import postgres from 'postgres'
import { afterAll, describe, expect, it } from 'vitest'
import { auth } from '@/auth/server'
import { errorCode, root } from './helpers'

const app = postgres(process.env.DATABASE_URL!, { max: 1 })
afterAll(async () => { await app.end() })

describe('catálogo do banco', () => {
  it('toda tabela de public e private tem RLS ativa e forçada', async () => {
    const rows = await root`
      select n.nspname || '.' || c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('public', 'private') and c.relkind in ('r', 'p') and not (c.relrowsecurity and c.relforcerowsecurity)`
    expect(rows.map((r) => r.t)).toEqual([])
  })
  it('PUBLIC não tem privilégio em nenhuma tabela', async () => {
    const rows = await root`select table_schema, table_name from information_schema.role_table_grants
      where table_schema in ('public', 'private', 'auth') and grantee = 'PUBLIC'`
    expect(Array.from(rows)).toEqual([])
  })
  it('a aplicação não alcança contas, senhas nem sessões', async () => {
    for (const role of ['app_server', 'app_user']) {
      const [r] = await root`select has_schema_privilege(${role}, 'auth', 'usage') as usage`
      expect(r.usage).toBe(false)
    }
    expect(await errorCode(app.unsafe('select * from auth.account'))).toBe('42501')
  })
  it('a conexão de autenticação não alcança os dados dos estabelecimentos', async () => {
    const [r] = await root`select count(*)::int as n from information_schema.role_table_grants
      where grantee = 'auth_server' and table_schema <> 'auth'`
    expect(r.n).toBe(0)
  })
  it('o Better Auth não encontra nada faltando nas tabelas', async () => {
    const { getMigrations } = await import('better-auth/db/migration')
    const { toBeCreated, toBeAdded } = await getMigrations(auth().options)
    expect({ toBeCreated, toBeAdded }).toEqual({ toBeCreated: [], toBeAdded: [] })
  })
  it('a conexão da aplicação, sem assumir um usuário, não lê nada', async () => {
    for (const t of ['establishments', 'memberships', 'profiles', 'audit_log', 'platform_admins']) {
      expect(await errorCode(app.unsafe(`select * from public.${t}`))).toBe('42501')
    }
  })
  it('nenhum papel envolvido ignora o RLS, nem o dono das tabelas', async () => {
    const rows = await root`select rolname, rolbypassrls, rolsuper from pg_roles
      where rolname in ('app_server', 'app_user', 'auth_server', 'praia_owner')`
    expect(rows).toHaveLength(4)
    for (const r of rows) expect([r.rolbypassrls, r.rolsuper]).toEqual([false, false])
    const [server] = await root`select rolinherit from pg_roles where rolname = 'app_server'`
    expect(server.rolinherit).toBe(false)
  })
  it('uma função nova em public não nasce executável pela aplicação', async () => {
    const owner = postgres('postgresql://praia_owner:owner_local@127.0.0.1:54322/praia', { max: 1 })
    try {
      await owner.unsafe('create function public.tmp_probe() returns int language sql as $$ select 1 $$')
      const [r] = await owner`select has_function_privilege('app_user', 'public.tmp_probe()', 'execute') as app`
      expect(r.app).toBe(false)
    } finally {
      await owner.unsafe('drop function if exists public.tmp_probe()')
      await owner.end()
    }
  })
})
