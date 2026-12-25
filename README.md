# PraiaOrder

SaaS de pedidos para barracas e restaurantes de praia. Fase 1: login, papéis, equipe e isolamento entre estabelecimentos.

## Rodar na sua máquina

Precisa de Node 26, pnpm 12 e Docker.

```bash
pnpm install
pnpm supabase start          # banco e login locais
cp .env.example .env         # preencha as chaves com `pnpm supabase status -o env`
pnpm dev
```

Primeiro admin da plataforma (a senha vem de variável para não ficar no histórico):

```bash
read -rs ADMIN_PASSWORD && export ADMIN_PASSWORD
ADMIN_USERNAME=seu.usuario ROOT_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
  node --env-file=.env scripts/create-platform-admin.ts
```

## Testes

| Comando | O que confere |
| --- | --- |
| `pnpm test` | regras puras |
| `pnpm test:db` | isolamento, papéis, contas e bloqueio de login no banco real |
| `pnpm test:e2e` | telas, no build de produção |
| `pnpm lint && pnpm typecheck` | código |
| `pnpm build:cf` | empacotamento para a Cloudflare |

## Regras de segurança para quem mexer no código

- Dados de usuário só por `withUser(userId, ...)`, com o `userId` vindo de `requireUser()`.
- Tabela nova: `ENABLE` e `FORCE ROW LEVEL SECURITY`, políticas e grants explícitos. Os testes de catálogo falham sem isso.
- A chave de serviço (`src/auth/admin.ts`) ignora o RLS: confira a permissão no banco antes de usá-la.

## Publicação (ainda não feita)

1. No Supabase (São Paulo): desligar o cadastro público, limitar a sessão (Authentication > Sessions: 24 h no máximo, 8 h sem uso; exige o plano Pro), manter "secure email change" ligado, aplicar `supabase/migrations` e definir uma senha forte para `app_server`. **Não rode `supabase/seed.sql`**, que tem a senha local.
2. Na Cloudflare: criar o Hyperdrive com a conexão direta do `app_server` e **cache de consultas desligado** (`wrangler hyperdrive create praia --connection-string=... --caching-disabled`). Com cache, um estabelecimento pode receber a resposta de outro.
3. Empacotar a partir de um clone limpo, **sem `.env`**: o `build:cf` copia o arquivo, com a chave de serviço, para dentro do pacote.
4. Ligar o Hyperdrive em `wrangler.jsonc` e gravar as variáveis com `wrangler secret put`.

## Limites conhecidos

- Não há "esqueci a senha": o dono redefine a senha da equipe. A senha do dono é redefinida por quem opera a plataforma, direto no Supabase.
- O Supabase limita logins por IP, e para ele todos vêm da Cloudflare. Antes de abrir ao público, ligar o envio do IP do cliente (`Sb-Forwarded-For`).
- Cinco erros de senha bloqueiam o usuário por 15 minutos, inclusive se outra pessoa estiver errando de propósito.
