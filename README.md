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
5. **Vercel**: importar este repositório e definir `DATABASE_URL` e `AUTH_DATABASE_URL` (conexão *pooled*, com os papéis `app_server` e `auth_server`, nunca o dono; o final da URL precisa ser `?sslmode=verify-full`), `BETTER_AUTH_SECRET` e `APP_URL` (o endereço https do site).

6. **Mercado Pago (opcional)**: criar a aplicação (Checkout Transparente, API de Orders), cadastrar a URL de redirecionamento `<APP_URL>/mercado-pago/retorno`, ligar o PKCE e definir `MP_CLIENT_ID` e `MP_CLIENT_SECRET` só em produção. Sem as duas, o pagamento pelo celular fica desligado. As chaves de cada dono são cifradas com uma chave derivada de `BETTER_AUTH_SECRET`: ao trocá-lo, cada dono precisa conectar de novo.

O plano grátis (Hobby) da Vercel é só para uso não comercial. Antes do primeiro cliente pagante, passe para o Pro.

Não dê aos ambientes de *preview* da Vercel as variáveis do banco de produção.

## Cardápio e pedidos

O dono ou o gerente monta o cardápio e cria setores e mesas. Cada mesa tem um QR para imprimir. O cliente lê o QR, monta o carrinho e envia. O garçom, a cozinha ou o bar confirma; se ninguém confirmar no prazo, o sistema confirma sozinho.

- Para quem não usa o celular, o garçom abre a mesa em Mesas e toca em Lançar pedido. Ele não recebe, não vende no balcão e não marca como entregue por ali; o banco recusa.
- O link `/delivery/<código>` com o delivery desligado é só o cardápio digital. O QR dele fica no Início do dono e do gerente.

- O dono ou o gerente cria eventos e promoções em Cardápio, Eventos. O cliente vê no cardápio e na página de apresentação. Com data, o evento some 6 horas depois de começar.
- `/loja/<nome>` é a página pública de cada estabelecimento. O endereço sai do nome no cadastro e não muda se o nome mudar, porque já pode estar divulgado.
- Em Configurações, Operação, o dono pode deixar o chamado tocar só para o garçom da mesa: o primeiro que atende, ou quem o gerente escolher em Mesas. Sem resposta em 2 minutos, toca para todos.

Ao publicar, aplique antes a migração nova no banco (`pnpm db:migrate`).

## Delivery

O dono liga em Configurações, Delivery: taxa, ponto no mapa e distância máxima (em linha reta). O cliente pede pelo link `/delivery/<código>`, sem senha, e acompanha pelo mesmo aparelho por 24 horas. Quem tem a função Entregador entra direto em Entregas.

- A posição do entregador só é enviada com a tela dele aberta e o celular desbloqueado. Ela é apagada quando a entrega termina.
- O mapa usa as imagens gratuitas do OpenStreetMap, sem garantia de serviço. O endereço delas fica só em `src/features/delivery/tiles.ts`.
- Pedido com pagamento pelo celular só segue para o preparo depois de pago.

## Conta por pessoa e cancelamento

Cada pessoa da mesa vê e paga a sua parte. Sem ninguém mexer, cada um paga o que pediu; a taxa de serviço segue o consumo.

- Dono, gerente, caixa e garçom dividem em Comandas, Dividir por pessoa: tudo por igual ou item por item. Depois do primeiro pagamento a divisão trava.
- Em dinheiro, a equipe toca na nota recebida e o troco sai pronto. O cliente pode avisar antes com quanto vai pagar.
- O cliente cancela na hora só o pedido ainda não confirmado e sem pagamento na comanda. Nos outros casos o garçom, o gerente ou o dono autoriza. Delivery que já saiu não cancela.
- O banco roda com `jit` desligado (na migração): compilar consultas curtas custava mais de meio segundo na conta.

## Estoque e relatórios

Só dono e gerente. O insumo passa a ser controlado na primeira contagem ou entrada; sem isso, nada baixa e nada avisa. A receita de cada prato fica no Cardápio, no lápis do produto.

- A baixa acontece uma vez, quando o pedido entra em preparo. Se ele for cancelado ou voltar para a confirmação, volta exatamente o que saiu.
- O saldo só muda pela função `move_stock` e pela baixa automática. Cada mudança fica em `stock_moves`. O saldo pode ficar negativo: a venda não trava por contagem errada.
- O custo é guardado no momento da venda, em `order_item_costs`. Venda anterior a isso usa o custo de hoje.
- Os relatórios ficam no Início (até 366 dias por consulta, no horário da Bahia). Pedido cancelado não entra.

## Limites conhecidos

- Recarregar a página sem sinal não abre o cardápio: o carrinho fica guardado, mas ainda não há app instalável.
- Quem fotografa o QR pode pedir de longe até o QR ser trocado; o limite é de 5 pedidos em 5 minutos por sessão.

- Não há "esqueci a senha": o dono redefine a senha da equipe. A senha do dono ainda não tem tela de redefinição.
- Cinco erros de senha bloqueiam o usuário por 15 minutos, inclusive se outra pessoa estiver errando de propósito.
