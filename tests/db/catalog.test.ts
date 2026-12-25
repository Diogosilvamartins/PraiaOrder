import postgres from 'postgres'
import { afterAll, describe, expect, it } from 'vitest'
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
  it('anon não tem privilégio em nenhuma tabela', async () => {
    const rows = await root`select table_name, privilege_type from information_schema.role_table_grants where table_schema = 'public' and grantee = 'anon'`
    expect(Array.from(rows)).toEqual([])
  })
  it('a conexão da aplicação, sem assumir um usuário, não lê nada', async () => {
    for (const t of ['establishments', 'memberships', 'profiles', 'audit_log', 'platform_admins']) {
      expect(await errorCode(app.unsafe(`select * from public.${t}`))).toBe('42501')
    }
  })
  it('o papel da aplicação não ignora o RLS', async () => {
    const [r] = await root`select rolbypassrls, rolsuper, rolinherit from pg_roles where rolname = 'app_server'`
    expect(r).toEqual({ rolbypassrls: false, rolsuper: false, rolinherit: false })
  })
})
