# PraiaOrder

SaaS multiestabelecimento para barracas e restaurantes de praia: pedidos por QR, comandas, pagamentos, PDV, delivery, estoque e relatórios. Login com [Better Auth](https://better-auth.com) dentro do app. **Em produção:** <https://praia-order.vercel.app>, na Vercel, com banco [Neon](https://neon.com) PostgreSQL.

## Rodar na sua máquina

Ambiente usado: Ubuntu no WSL2. Precisa de Node 26, pnpm 12 e Docker (PostgreSQL 17).

```bash
pnpm install
docker compose up -d --wait   # Postgres local na porta 54322
MIGRATION_DATABASE_URL=postgresql://praia_owner:owner_local@127.0.0.1:54322/praia pnpm db:migrate --local
cp .env.example .env          # preencha BETTER_AUTH_SECRET com `openssl rand -base64 32`
pnpm dev
```

## Políticas de desenvolvimento

Aprovadas em 27/12/2026; valem para pessoas e agentes. O `/ai-context` sobrescreve `AGENTS.md`, `CLAUDE.md` e `docs/agents/` e lê só as 60 primeiras linhas daqui: mantenha políticas, regras e testes neste trecho.

1. **Banco de dados:** migração remota só por responsável autorizado, com aprovação explícita. Agentes usam exclusivamente o banco local (`pnpm db:migrate --local`).
2. **Segredos:** agentes não leem, exibem nem versionam `.env`, credenciais, tokens ou chaves privadas. A referência é o `.env.example`.
3. **Logs:** nunca o objeto completo do erro. Só informação sanitizada, sem credenciais, dados pessoais ou dados financeiros sensíveis.
4. **Idioma:** documentação, interfaces, comentários explicativos e descrições de testes em português brasileiro; identificadores técnicos em inglês, conforme as convenções existentes.
5. **Segurança do banco:** toda função `SECURITY DEFINER` tem controle de autorização adequado e permissões explícitas. Preserve o isolamento multi-tenant e as políticas RLS.
6. **Qualidade:** lint, typecheck e testes unitários antes de toda entrega; testes de banco e E2E conforme o impacto; CI completo nos PRs.
7. **Controle de versão:** trabalhe em branch separada. Nunca faça push direto na `main`. Merge e deploy manual, só com autorização explícita.

### Regras técnicas

- **Dados da equipe** só por `withUser(userId, ...)`, com o `userId` de `requireUser()` ou `sessionUser()`, nunca de formulário ou URL.
- **Sessão:** o middleware só vê se existe cookie. Página e action da equipe chamam `requireUser()`, direto ou por `pageContext`/`formAction`; route handler, `sessionUser()`.
- **Tabela nova:** `ENABLE` e `FORCE ROW LEVEL SECURITY`, políticas e grants explícitos, mais `owner_functions` se uma função `SECURITY DEFINER` precisar.
- **Função `SECURITY DEFINER`:** o RLS por estabelecimento não a limita. Ela confere papel e estabelecimento, ou a sessão do cliente, antes de ler ou gravar; usa `set search_path = ''` e `EXECUTE` só para o papel certo.
- **`src/auth/admin.ts`** mexe em qualquer conta, sem RLS: confira a permissão no banco antes. **Nunca crie `/api/auth`.**
- **Migração:** mudança em arquivo novo (o já aplicado não roda de novo), compatível com a versão anterior do app.
- **Vercel:** *previews* nunca recebem as variáveis do banco de produção. **Dependências:** versão exata, sem faixas.

## Testes

O CI (`.github/workflows/ci.yml`) roda **tudo** em todo pull request e push na `main`: audit, lint, typecheck, `test`, `test:db`, banco recriado e `test:e2e`. O recorte local abaixo só adianta o resultado.

| Comando | Rode localmente quando mudar |
| --- | --- |
| `pnpm lint && pnpm typecheck && pnpm test` | qualquer código |
| `pnpm test:db` | `db/`, `scripts/`, `src/auth/`, `src/db/`, `src/features/`, rotas e actions; sempre em autenticação, permissão, pagamento, pedido, estoque e delivery |
| `pnpm test:e2e` | telas, componentes, rotas, actions, `public/`, middleware, cabeçalhos e fluxos de pagamento, pedido ou delivery |
| `pnpm audit --prod --audit-level=high` | dependências |

- Os testes gravam no banco do `.env`: use só o banco local.
- Fora do CI, o Playwright reaproveita o que já estiver na porta 3000. Pare o `pnpm dev` antes, para testar o build de produção.
- `test:db` deixa centenas de estabelecimentos, e a Plataforma mostra só 200. Para repetir o CI, recrie o banco antes do e2e: `docker compose down -v` (**apaga os dados locais**), suba de novo e migre.

## Primeiro admin da plataforma

A senha vem de variável para não ficar no histórico:

```bash
read -rs ADMIN_PASSWORD && export ADMIN_PASSWORD
ADMIN_USERNAME=seu.usuario MIGRATION_DATABASE_URL=postgresql://praia_owner:owner_local@127.0.0.1:54322/praia \
  node scripts/create-platform-admin.ts
```

## O que está implementado

| Área | Situação no código |
| --- | --- |
| Contas e equipe | Login por usuário e senha, 7 funções, gestão de usuários, áreas do menu escondidas por função |
| Mesa | QR, cardápio, pedido, chamada do garçom, conta por pessoa, cancelamento, cupom |
| Operação | Quadro de pedidos, mapa de mesas, lista de espera, comandas, PDV com caixa |
| Pagamento | Registro manual; Pix e cartão pelo Mercado Pago (opcional) |
| Delivery | Pedido por link, tela do entregador com GPS, acompanhamento pelo cliente |
| Gestão | Cardápio com custos, eventos, estoque, relatórios, comissão, página pública |
| Plataforma | Cadastro e suspensão de estabelecimentos, mensalidade marcada à mão |
| Celular | App instalável, cardápio da mesa guardado sem sinal, aviso com a tela bloqueada |

Detalhes por assunto em [`docs/agents/`](docs/agents/project_overview.md).

## Isolamento entre estabelecimentos

Duas camadas, e as duas são necessárias:

1. **Acesso direto a tabelas:** dentro de `withUser`, a conexão vira `app_user` e o RLS filtra por vínculo e função.
2. **Funções `SECURITY DEFINER`:** rodam como o dono das tabelas. Quem separa os estabelecimentos é a checagem dentro da função (`private.has_role`, `private.role_in`, `private.lock_tab`...), não o RLS.

O cliente não tem conta nem acesso a tabelas: o app manda o hash do cookie dele para funções `private.*`. `tests/db/catalog.test.ts` confere que toda tabela de `public` e `private` tem RLS ativa e forçada. As tabelas do schema `auth` não têm RLS; só o papel `auth_server` as alcança.

## Produção

| Item | Valor |
| --- | --- |
| Endereço | <https://praia-order.vercel.app> |
| Hospedagem | Vercel, região `gru1` (`vercel.json`) |
| Banco | Neon PostgreSQL |
| Repositório | [Diogosilvamartins/PraiaOrder](https://github.com/Diogosilvamartins/PraiaOrder) |

- A Vercel está ligada ao repositório: cada branch enviada gera um *preview*, e a `main` dispara um deploy sozinha. Por isso o merge também é uma decisão de publicação.
- Versão com migração: um responsável autorizado aplica a migração no Neon, com aprovação explícita, **antes** do merge na `main`.
- Deploy manual só com autorização.

### Configurar um ambiente do zero

Referência para o responsável autorizado; agentes não executam estes passos:

1. **Neon**: criar o projeto em São Paulo (`aws-sa-east-1`), sem ligar o Neon Auth.
2. **Na sua máquina**, com a conexão direta do dono do banco: `MIGRATION_DATABASE_URL=... pnpm db:migrate` (sem `--local`, com `?sslmode=verify-full` no fim da URL).
3. No SQL Editor do Neon: `alter role app_server password '...'` e `alter role auth_server password '...'`, com senhas longas e diferentes.
4. Criar o admin com `scripts/create-platform-admin.ts`.
5. **Vercel**: importar este repositório e definir `DATABASE_URL` e `AUTH_DATABASE_URL` (conexão *pooled*, com os papéis `app_server` e `auth_server`, nunca o dono; o final da URL precisa ser `?sslmode=verify-full`), `BETTER_AUTH_SECRET` e `APP_URL` (o endereço https do site).
6. **Mercado Pago (opcional)**: criar a aplicação (Checkout Transparente, API de Orders), cadastrar a URL de redirecionamento `<APP_URL>/mercado-pago/retorno`, ligar o PKCE e definir `MP_CLIENT_ID` e `MP_CLIENT_SECRET` só em produção. As chaves de cada dono são cifradas com uma chave derivada de `BETTER_AUTH_SECRET`: ao trocá-lo, cada dono precisa conectar de novo.

O plano grátis (Hobby) da Vercel é só para uso não comercial. Antes do primeiro cliente pagante, passe para o Pro.

## Cardápio e pedidos

O dono ou o gerente monta o cardápio e cria setores e mesas. Cada mesa tem um QR para imprimir. O cliente lê o QR, monta o carrinho e envia. O garçom, a cozinha ou o bar confirma; se ninguém confirmar no prazo e a confirmação automática estiver ligada, o sistema confirma sozinho.

- Para quem não usa o celular, o garçom abre a mesa em Mesas e toca em Lançar pedido. Ele não recebe, não vende no balcão e não marca como entregue por ali; o banco recusa.
- O link `/delivery/<código>` com o delivery desligado é só o cardápio digital. O QR dele fica no Início do dono e do gerente.
- O dono ou o gerente cria eventos e promoções em Cardápio, Eventos. O cliente vê no cardápio e na página de apresentação. Com data, o evento some 6 horas depois de começar.
- `/loja/<nome>` é a página pública de cada estabelecimento. O endereço sai do nome no cadastro e não muda se o nome mudar, porque já pode estar divulgado.
- Em Configurações, Operação, o dono ou o gerente pode deixar o chamado tocar só para o garçom da mesa: o primeiro que atende, ou quem for escolhido em Mesas. Sem resposta em 2 minutos, toca para todos.

## Pagamentos e conciliação

- O pagamento pelo celular exige `MP_CLIENT_ID` e `MP_CLIENT_SECRET`, a conta do Mercado Pago conectada pelo dono e, na mesa, a opção "cliente paga pela própria tela" ligada. No delivery essa opção não se aplica.
- O banco decide o valor. Se não der para cobrar exatamente o que a pessoa viu, nada é cobrado.
- Não há webhook. O app pergunta ao Mercado Pago pelas cobranças não resolvidas enquanto alguma tela da equipe ou do cliente estiver consultando novidades. A que ficou sem resposta, e por isso sem o número do pedido, é procurada pela referência externa, com intervalos que crescem com a idade dela.
- Só vira pagamento o que o Mercado Pago confirma como creditado, com a mesma referência e o mesmo valor. Se a comanda já tiver fechado, o Pix atrasado é registrado nela assim mesmo, e o recebido pode passar do total.
- Recebimento online não pode ser desfeito no app; a devolução é feita no Mercado Pago.
- Recebimentos entram no caixa que estiver aberto. Sem caixa aberto, o recebimento em Comandas é aceito e fica fora de qualquer caixa; no PDV, a venda com pagamento é recusada.

## Delivery

O dono ou o gerente liga em Configurações, Delivery: taxa, ponto no mapa e distância máxima (em linha reta). O cliente pede pelo link `/delivery/<código>`, sem senha, e acompanha pelo mesmo aparelho por 24 horas. Quem tem a função Entregador entra direto em Entregas.

- A posição do entregador só é enviada com a tela dele aberta e o celular desbloqueado. Ela é apagada quando a entrega termina, volta ao balcão ou é cancelada.
- O mapa usa as imagens gratuitas do OpenStreetMap, sem garantia de serviço. O endereço delas fica só em `src/features/delivery/tiles.ts`.
- Pedido para pagar pelo celular não é confirmado **automaticamente** antes de pago. A equipe pode confirmar à mão, mesmo sem o pagamento.

## Conta por pessoa e cancelamento

Cada pessoa da mesa vê e paga a sua parte. Sem ninguém mexer, cada um paga o que pediu; a taxa de serviço segue o consumo.

- Dono, gerente, caixa e garçom dividem em Comandas, Dividir por pessoa: tudo por igual ou item por item. A divisão trava depois do primeiro pagamento e enquanto houver cobrança online dos últimos 10 minutos em andamento.
- Em dinheiro, a equipe toca na nota recebida e o troco sai pronto. O cliente pode avisar antes com quanto vai pagar.
- O cliente cancela na hora só o pedido ainda não confirmado e com a divisão destravada. Nos outros casos o garçom, o gerente ou o dono autoriza. Delivery que já saiu não cancela pelo cliente.
- O banco roda com `jit` desligado (na migração): compilar consultas curtas custava mais de meio segundo na conta.

## Estoque e relatórios

Só dono e gerente. O insumo passa a ser controlado na primeira contagem ou entrada; sem isso, nada baixa e nada avisa. A receita de cada prato fica no Cardápio, no lápis do produto.

- A baixa acontece uma vez, quando o pedido sai de "aguardando". Se ele for cancelado ou voltar para a confirmação, volta exatamente o que saiu.
- O saldo só muda pela função `move_stock` e pela baixa automática. Cada mudança fica em `stock_moves`. O saldo pode ficar negativo: a venda não trava por contagem errada.
- O custo é guardado quando o item é pedido, em `order_item_costs`. Venda anterior a isso usa o custo de hoje.
- Os relatórios ficam no Início (até 366 dias por consulta, no horário da Bahia). Pedido cancelado não entra. O garçom vê só a própria comissão.

## Limites conhecidos

O código se comporta assim hoje:

- **Cartão sem resposta só é conciliado quando a busca acha o pedido.** O app procura a cobrança no Mercado Pago pela referência externa. Enquanto não achar, ou se houver duas ordens sem as duas aprovadas, o pagamento não entra na comanda, e a mesma pessoa pode gerar um Pix na hora, ou tentar outro cartão depois de 10 minutos, e pagar de novo. O formato da resposta da busca ainda não foi conferido no ambiente de teste do Mercado Pago.
- **Cobrança de uma conta do Mercado Pago que não está mais conectada não é consultada.**
- **Cartão em análise só bloqueia outro cartão de mesmo valor.** A mesma pessoa consegue abrir um Pix, ou um cartão de valor diferente.
- **Devolução feita no Mercado Pago não volta para o app:** cobrança paga não é consultada de novo.
- **Sem tela aberta, nada anda:** confirmação automática, conciliação e limpeza de dados pessoais dependem de alguém consultando.
- **Parte dos logs de conta e login ainda descumpre a política de logs**, porque grava o objeto de erro inteiro: `src/auth/admin.ts`, `src/auth/sign-in.ts`, `src/app/senha/actions.ts` e `src/features/team/accounts.ts`.
- Sem sinal, só o cardápio da mesa já aberto antes reabre. Enviar pedido e usar as telas da equipe exige internet.
- Quem fotografa o QR pode pedir de longe até o QR ser trocado; o limite é de 5 pedidos em 5 minutos por sessão e 10 por mesa.
- Não há "esqueci a senha": o dono redefine a de quem não é dono, e o gerente, a de quem está abaixo dele. A senha do dono ainda não tem tela de redefinição.
- Cinco erros de senha bloqueiam o usuário por 15 minutos, inclusive se outra pessoa estiver errando de propósito.

## Recomendações futuras (não implementadas)

Nada desta lista existe no código:

1. Bloquear nova cobrança da mesma pessoa, por Pix ou cartão e de qualquer valor, enquanto houver cartão em análise ou sem resposta.
2. Receber webhook do Mercado Pago e refletir devoluções.
3. Adequar à política de logs as 8 chamadas que gravam o objeto inteiro.
4. Agendar confirmação automática, conciliação e limpeza, sem depender de tela aberta.
5. Criar a redefinição de senha do dono.
6. Testar automaticamente que toda função `SECURITY DEFINER` confere permissão.
