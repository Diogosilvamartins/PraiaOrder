# PraiaOrder

SaaS de pedidos para barracas e restaurantes de praia. Fase 1: login, papéis, equipe e isolamento entre estabelecimentos.

Banco no [Neon](https://neon.com) (Postgres), login com [Better Auth](https://better-auth.com) dentro do próprio app, hospedagem na Vercel.

## Rodar na sua máquina

Precisa de Node 26, pnpm 12 e Docker.

```bash
pnpm install
docker compose up -d --wait   # Postgres local na porta 54322
MIGRATION_DATABASE_URL=postgresql://praia_owner:owner_local@127.0.0.1:54322/praia pnpm db:migrate --local
cp .env.example .env          # preencha BETTER_AUTH_SECRET com `openssl rand -base64 32`
pnpm dev
```

Primeiro admin da plataforma (a senha vem de variável para não ficar no histórico):

```bash
read -rs ADMIN_PASSWORD && export ADMIN_PASSWORD
ADMIN_USERNAME=seu.usuario MIGRATION_DATABASE_URL=postgresql://praia_owner:owner_local@127.0.0.1:54322/praia \
  node scripts/create-platform-admin.ts
```

## Testes

| Comando | O que confere |
| --- | --- |
| `pnpm test` | regras puras |
| `pnpm test:db` | isolamento, papéis, contas, sessões e bloqueio de login no banco real |
| `pnpm test:e2e` | telas, no build de produção |
| `pnpm lint && pnpm typecheck` | código |

## Regras de segurança para quem mexer no código

- Dados de usuário só por `withUser(userId, ...)`, com o `userId` vindo de `requireUser()`.
- Tabela nova: `ENABLE` e `FORCE ROW LEVEL SECURITY`, políticas e grants explícitos, mais a política `owner_functions` se uma função `SECURITY DEFINER` precisar dela.
- O middleware não valida sessão. Toda página e toda ação chamam `requireUser()`.
- `src/auth/admin.ts` mexe em qualquer conta: confira a permissão no banco antes.
- Não crie a rota `/api/auth`: o Better Auth é chamado só pelo servidor.

## Publicação (ainda não feita)

1. **Neon**: criar o projeto em São Paulo (`aws-sa-east-1`), sem ligar o Neon Auth.
2. **Na sua máquina**, com a conexão direta do dono do banco: `MIGRATION_DATABASE_URL=... pnpm db:migrate` (sem `--local`, com `?sslmode=verify-full` no fim da URL).
3. No SQL Editor do Neon: `alter role app_server password '...'` e `alter role auth_server password '...'`, com senhas longas e diferentes.
4. Criar o admin com `scripts/create-platform-admin.ts`.
5. **Vercel**: importar este repositório e definir `DATABASE_URL` e `AUTH_DATABASE_URL` (conexão *pooled*, com os papéis `app_server` e `auth_server`, nunca o dono; troque o final da URL por `?sslmode=verify-full`, sem `channel_binding`), `BETTER_AUTH_SECRET` e `APP_URL` (o endereço https do site).

O plano grátis (Hobby) da Vercel é só para uso não comercial. Antes do primeiro cliente pagante, passe para o Pro.

Não dê aos ambientes de *preview* da Vercel as variáveis do banco de produção.

## Limites conhecidos

- Não há "esqueci a senha": o dono redefine a senha da equipe. A senha do dono ainda não tem tela de redefinição.
- Cinco erros de senha bloqueiam o usuário por 15 minutos, inclusive se outra pessoa estiver errando de propósito.
