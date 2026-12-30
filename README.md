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
| Pagamento | Registro manual; Pix e cartão pelo Mercado Pago (opcional); conciliação, resolução manual, pendências, baixas, excedentes, métricas e proteção contra cobrança duplicada, em avaliação controlada |
| Delivery | Pedido por link, tela do entregador com GPS, acompanhamento pelo cliente |
| Gestão | Cardápio com custos, eventos, estoque, relatórios, comissão, página pública |
| Plataforma | Cadastro e suspensão de estabelecimentos, mensalidade marcada à mão, nível de proteção contra cobrança duplicada |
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
- O app pergunta ao Mercado Pago pelas cobranças não resolvidas enquanto alguma tela da equipe ou do cliente estiver consultando novidades, pelo [agendador](#agendador-da-conciliação), sem tela aberta, e quando chega um [aviso do Mercado Pago](#avisos-do-mercado-pago-webhook). A que ficou sem resposta, e por isso sem o número do pedido, é procurada pela referência externa, com intervalos que crescem com a idade dela. Não há prazo garantido para o resultado.
- Cobrança sem resultado além do prazo (5 min depois de o Pix vencer, 5 min para o cartão sem resposta, 30 min para o cartão em análise) vai para a tela Pagamentos, onde dono ou gerente pede uma nova consulta ou decide com justificativa e evidência.
- Só vira pagamento o que o Mercado Pago confirma como creditado, com a mesma referência e o mesmo valor. Se a comanda já tiver fechado, o Pix atrasado é registrado nela assim mesmo, e o recebido pode passar do total.
- Recebimento online não pode ser desfeito no app; a devolução é feita no Mercado Pago.
- Recebimentos entram no caixa que estiver aberto. Sem caixa aberto, o recebimento em Comandas é aceito e fica fora de qualquer caixa; no PDV, a venda com pagamento é recusada.

### Cobranças anteriores à correção

Ao aplicar a migração `20261227000012_legacy_charges.sql`, o banco grava a data de implantação. Nenhuma cobrança antiga é apagada nem encerrada pela idade.

| Grupo | Tratamento |
| --- | --- |
| Não resolvida | O agendador dá uma parcela própria a ela, em lotes, e a consulta. Com a proteção ligada, o valor fica reservado |
| Não resolvida, de conta trocada, desconectada ou desconhecida | Não é consultada; vai para resolução manual em Pagamentos |
| Encerrada sem número da ordem, de até 30 dias antes da implantação | Procurada pela referência por 30 dias depois da implantação; só muda com prova de crédito. A conta não é desconectada nem trocada nesse período |
| Encerrada sem número da ordem, mais antiga | Só aparece no inventário |
| Comanda paga acima do total | Só aparece no inventário e na lista de Pagamentos |

Dono e gerente recebem 1 aviso por estabelecimento e veem o próprio inventário em Pagamentos. O inventário de todos os estabelecimentos sai por `MIGRATION_DATABASE_URL=... pnpm payments:inventory`: quantidade e valor por grupo e id do estabelecimento, sem nome, mesa ou WhatsApp, numa transação somente leitura. Em um banco remoto, a URL termina em `?sslmode=verify-full`. **Em produção, só responsável autorizado o executa**; agentes não.

## Proteção contra cobrança duplicada

**Avaliação controlada: a integração ainda não está pronta para produção.** Cada estabelecimento tem um nível, guardado no banco (`payment_protection`), que só o admin da plataforma muda, na tela Plataforma.

| Nível | O que o banco faz |
| --- | --- |
| `desligada` (padrão) | Regras anteriores: só a cobrança de outra pessoa feita há menos de 10 min desconta do que falta |
| `online` | Nenhuma cobrança online nova passa do que falta descontado o que está reservado. Reserva toda cobrança sem resultado, de qualquer pessoa e idade |
| `completa` | As regras de `online` e, além delas, o caixa, o PDV e a entrega deixam de receber o que está reservado |

### Implementado

- O nível sobe um de cada vez e desce sempre, inclusive com cobranças abertas. Nada é apagado, e cada mudança vai para `audit_log` com o nível anterior, o novo e as confirmações.
- Para subir a `online`, o banco confere que o agendador concluiu uma execução dentro do limite (2 vezes a frequência dele mais 15 min; 45 min na configuração inicial) e que não há cobrança sem resultado sem parcela. Quem ativa confirma o que o banco não sabe: a versão publicada tem a proteção e o inventário de cobranças antigas foi conferido.
- Para subir a `completa`, só a partir de `online`. Quem ativa confirma a versão publicada e a lista, conferida com o dono, das comandas abertas em que pago + reservado passa do total. A auditoria guarda quantas eram. A lista aparece para dono e gerente em Pagamentos; a Plataforma vê só a quantidade.
- No nível `online`, a sessão com cobrança sem resultado não abre outra, a divisão da conta fica travada enquanto houver cobrança sem resultado, e as telas mostram o valor reservado.
- No nível `completa`, o recebimento presencial vai só até o disponível, a venda do PDV que passaria dele é recusada inteira, e a entrega com cobrança sem resultado só é concluída pela exceção de dono ou gerente ("Entregar com pendência").
- A Plataforma mostra o nível, o que falta para subir, a situação do agendador e, por estabelecimento, só contagens e idades. A falha do agendador é calculada na leitura: cobre erro, agendamento desligado e execução pulada.

### Depois da cobrança: pendência, baixa, excedente e estorno

Vale em todos os níveis. Só dono e gerente, na tela Pagamentos, com justificativa; cada decisão fica registrada e não se apaga.

- **Pendência:** liberar a mesa ou concluir a entrega sem receber deixa o valor em aberto na comanda original.
- **Baixa:** como prejuízo ou cortesia, sem registrar pagamento. As duas classes nunca são somadas. Recebimento posterior na mão recupera a pendência e o prejuízo, mas não a cortesia; crédito do Mercado Pago recupera qualquer uma.
- **Excedente:** o pago a mais fica aberto até ser devolvido ou destinado com autorização do cliente.
- **Estorno e contestação:** quando uma consulta ao Mercado Pago os informa, o valor devolvido sai do recebido e volta a ser devido em separado ("saldo por estorno"). Contestação encerrada fica "a conferir" e não é contada como perda. Em Pagamentos → Solicitar estorno, dono ou gerente solicita a devolução integral ou parcial de Pix ou cartão. Só o dono aprova ou recusa. A aprovação envia dinheiro pelo Mercado Pago. Confira o final da ordem, valor e horário. Se ficar a confirmar, use Consultar status, sem repetir a devolução pelo painel externo. A lista mostra até 100 cobranças elegíveis recentes. Contestação, conta divergente ou devolução manual na comanda impedem o envio. A solicitação fica bloqueada se não houver confirmação após uma falha de comunicação. Consulte o extrato antes de qualquer intervenção.
- **Reversão:** baixa, recebimento de pendência, desfecho de excedente e decisão de cobrança podem ser revertidos; o registro original permanece.

### Código entre aparelhos

Com a proteção em `online` ou `completa`, quem gerou a cobrança pode mostrar na tela da mesa um código para continuar o mesmo pagamento em outro celular. Ele vale por 10 minutos, só 1 por vez, e é invalidado no 5º erro. O banco guarda só o hash da parte secreta. O vínculo não permite cancelar nem estornar, e não existe no delivery.

### Métricas e alertas

Dono e gerente veem em Pagamentos os números do próprio estabelecimento e os alertas abertos: cobrança para resolver, suspeita de pagamento em dobro, excedente, pendência, crédito depois de "não cobrado" ou de baixa, estorno, contestação, chave do Mercado Pago recusada e cobrança sem consulta no prazo. Cada condição gera 1 alerta até terminar; o de crédito depois de uma decisão e o de estorno aparecem por 7 dias. Sem tela aberta, o aviso no celular depende do agendador.

### Limitações do nível `online`

No nível `completa`, o banco fecha a primeira delas.

- A equipe ainda pode receber valor reservado (D2): em Comandas, na venda do PDV para a mesa e na entrega concluída. A tela avisa, mas não impede, e o cliente pode pagar 2 vezes.
- Em Entregas, concluir ainda exige registrar o que falta como recebido. A saída é cancelar o Pix, conciliar agora ou resolver a cobrança.
- O banco não sabe qual versão do app está publicada: vale a confirmação de quem ativa.

### Ativar

Ativar é passo de um responsável autorizado, um estabelecimento por vez: conferir o inventário (`pnpm payments:inventory`), resolver os casos de conta desconhecida ou trocada, conferir a última execução do agendador, explicar à equipe que o aviso não bloqueia e só então subir o nível. Para `completa`, conferir antes com o dono a lista de comandas com pago + reservado acima do total, resolver cada uma e ter dono ou gerente disponível no turno. Um estabelecimento por vez.

### Voltar atrás

Antes de voltar o app, é preciso descer o nível ao que a versão de destino suporta, porque o nível fica no banco e a versão antiga não tem a tela para mudá-lo:

| Versão de destino | Passo | O que volta a acontecer |
| --- | --- | --- |
| Tem as métricas (`20261227000020_payment_metrics.sql`) | Nenhum: o nível pode ficar | Nada |
| Tem a ativação (`20261227000013_payment_activation.sql`), sem as métricas | Manter em `online` (se estiver em `completa`, descer o nível para `online`) | Saindo de `completa`, a equipe volta a poder receber valor reservado (D2); alertas novos aparecem com texto genérico, e a chave recusada deixa de ser anotada |
| Anterior à ativação | Descer o nível para `desligada` e só então voltar o app | Cobrança online pode cobrar de novo o que já está reservado há mais de 10 min ou pela própria pessoa, e a divisão destrava depois de 10 min |

As migrações ficam: nenhum dado é apagado.

## Checkout online no PDV

Com caixa aberto e Mercado Pago conectado, escolha os produtos e o destino, toque diretamente em **Pix** para gerar o QR Code ou em **Crédito** ou **Débito** para abrir o formulário do Mercado Pago na modalidade escolhida. O pedido já segue para preparo, sem baixa manual nem entrega automática. A cobrança é do total dessa venda, incluindo o serviço da mesa quando aplicável. O cliente escolhe Pix ou, com chave pública disponível, cartão pelo formulário do Mercado Pago. Entregue após a confirmação. O recibo fica disponível na tela paga.

O operador que abriu a venda pode voltar ao PDV e retomar um dos seus 30 checkouts em aberto mais recentes. Sair da tela não cancela o pedido nem a cobrança. Se o cliente desistir, confira a cobrança em Pagamentos e siga o fluxo de cancelamento do pedido. O checkout não permite trocar de meio enquanto aguarda confirmação. Se houver um checkout seu em aberto entre os 30 mais recentes com o mesmo destino e total, o PDV oferece retomar o pedido ou confirmar uma venda distinta. Dinheiro continua manual. Sem integração ativa, Pix, crédito e débito continuam manuais.

Aplique a migração `20261229000002_pdv_checkout.sql` antes de publicar. Sem ela, o PDV anterior continua com os meios manuais.

## Avisos do Mercado Pago (webhook)

`POST /mercado-pago/avisos`, pública: o Mercado Pago não tem sessão. O aviso só dispara uma consulta; o que o corpo diz sobre situação ou valor nunca é usado. Se as notificações chegam para contas conectadas por OAuth **ainda não foi confirmado** (NC-08, no [portão de produção](#portão-de-produção)).

- Só vale com assinatura `x-signature` conferida com `MP_WEBHOOK_SECRET` (HMAC-SHA256, comparação de tempo constante), como no SDK oficial. A idade do `ts` não é conferida, porque a unidade dele não está confirmada. Sem assinatura válida ou sem o segredo, responde 401 sem ler o corpo nem consultar nada.
- Aviso autêntico é gravado em `private.payment_notices`, sem o corpo, antes do 200; a consulta roda depois da resposta. A cobrança é achada pela referência e só vale se for da conta que mandou. Cobrança desconhecida responde o mesmo 200, fica gravada sem valor e sem estabelecimento e não muda nada.
- Se a consulta falhar, o aviso continua pendente, e o agendador e as telas tentam de novo. O aviso pendente reabre a consulta até de cobrança aprovada ou decidida como "não cobrado" há mais de 30 dias, respeitando os 6 s por cobrança e o `Retry-After`.
- Recusados só viram contagem: somados em memória e gravados em lotes em `private.webhook_rejects`, 1 linha por hora para toda a plataforma e até 60 gravações por linha. No teto, a Plataforma mostra "ou mais". O log leva o código, o total e as contagens por motivo, no máximo 1 linha por minuto em cada instância. É uma contagem aproximada: o que ainda está em memória se perde se a instância encerrar.
- Outras respostas: 413 para corpo acima de 16 KB; 500 quando não deu para gravar, para o Mercado Pago reenviar.

No log `Aviso do Mercado Pago recusado`, `missing_secret` indica configuração ausente no servidor e `missing_signature` indica cabeçalho ausente ou vazio. `invalid_ts` e `invalid_v1` indicam campos ausentes ou malformados. `mismatch` indica assinatura divergente. Os sufixos `_no_data_id`, `_no_request_id` e `_no_ids` indicam quais identificadores faltavam nessa comparação. Nenhum motivo comprova a origem da requisição. O banco guarda apenas o total por hora.

**Ligar, só por responsável autorizado:** publicar o app com a migração aplicada, definir `MP_WEBHOOK_SECRET` em produção com a assinatura secreta do painel e cadastrar no painel da aplicação a URL `<APP_URL>/mercado-pago/avisos`, com o tópico de ordens (`order`).

**Desligar:** remover a URL no painel do Mercado Pago, ou voltar o app. O agendador continua, o nível de proteção não precisa descer e a migração fica. Sem webhook, apenas a versão com a conferência complementar pode detectar estornos de pagamentos aprovados automaticamente.

**Se NC-08 não se confirmar:** não cadastrar a URL (ou removê-la). A conciliação periódica passa a ser o mecanismo principal, a cobertura de estornos e contestações fica limitada, a integração não é declarada pronta para produção e a decisão volta ao desenvolvedor.

## Portão de produção

A integração com o Mercado Pago não é declarada pronta para produção enquanto faltar alguma das 3 conferências abaixo. **As 3 estão pendentes.** Ligar um nível de proteção antes disso é avaliação controlada.

### 1. Webhook com conta conectada por OAuth (NC-08)

Conferir, com confirmação oficial ou teste no Mercado Pago, que a notificação chega para uma conta conectada por OAuth, que a assinatura confere (inclusive as maiúsculas de `data.id` e a unidade de `ts`) e que o corpo traz `type`, `user_id` e `data.external_reference`.

- Situação: pendente
- Data:
- Responsável:
- Evidência:

### 2. Estados de contestação e campos de valor e conta recebedora (NC-12)

Conferir o que `settled` e `reimbursed` significam em `charged_back` e em que campos vêm o valor devolvido ou contestado, a conta que recebeu a ordem e a data de aprovação. O GET por ID já soma reembolsos parciais com status `processed` vinculados a um único pagamento, conforme o [exemplo oficial](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/payment-management/refunds-cancellations). Validar o fluxo na conta conectada. Conta recebedora e data de aprovação ainda contam como ausentes (`src/features/online-payment/mercado-pago.ts`).

- Situação: pendente
- Data:
- Responsável:
- Evidência:

### 3. Saída dos planos gratuitos

Operação comercial fora dos planos gratuitos, com a Vercel Pro (o Hobby é só para uso não comercial) e o Neon pago.

- Situação: pendente
- Data:
- Responsável:
- Evidência:

## Agendador da conciliação

1 agendamento global, `conciliar-pagamentos`, declarado só no `vercel.json`: `GET /mercado-pago/conciliar` a cada 15 min ([Vercel Schedules](https://vercel.com/docs/schedules)). Criar estabelecimento não cria agendamento.

- A rota aceita `GET` e `POST` com `Authorization: Bearer <CRON_SECRET>`. Sem o segredo certo, ou sem `CRON_SECRET` definida, responde 401 antes de tocar no banco. A resposta só leva 3 contagens: `checked`, `changed` e `failed`.
- 1 execução por vez, com trava que vence em 2 min. O mesmo `ce-id` não roda 2 vezes. Cada execução separa até 100 cobranças, em levas de 10 e em rodízio entre os estabelecimentos, e para de separar aos 30 s; o resto fica para a próxima.
- Aplicar a migração `20261228000001_paid_recheck.sql` antes de atualizar o agendador. Se a seleção principal vier vazia e ainda houver tempo e vagas, uma última leva consulta até 10 cobranças pagas pela ordem mais antiga de conferência (ou mudança de estado, se nunca conferida). A seleção exige conta de origem conectada, ID da ordem, ausência de aviso pendente e respeito ao Retry-After. São elegíveis os estados aprovado, parcialmente devolvido e em contestação, de 30 minutos até 90 dias após a entrada no estado atual. A última consulta deve ter ocorrido há pelo menos 24 horas ou nunca ter ocorrido. A janela de 90 dias é uma escolha operacional do app.
- A conferência complementar entra nas contagens da execução. `remaining` mede só a fila principal. A cada 15 minutos são no máximo 960 conferências extras por dia na plataforma inteira. Com fila contínua pode não sobrar capacidade. Não há garantia de detecção em 24 horas.
- Cada execução fica registrada em `private.reconcile_runs`: início, fim, resultado, contagens, o que sobrou e a frequência. O agendador só concilia pagamentos: confirmação automática e limpeza de dados pessoais continuam dependendo de tela aberta.

Limites da estratégia inicial, que serve só para desenvolvimento e avaliação:

- Vercel Schedules está em beta. No Hobby, o intervalo mínimo é de 15 min, com variação de até 15 min: o intervalo real pode chegar perto de 30 min.
- O Hobby dá 5.000 execuções por período para a equipe inteira, somando outros projetos e execuções manuais. `*/15` usa até 2.976 em 31 dias; um segundo agendamento igual passaria do limite, e a Vercel pula execuções.
- Erro ou timeout não é repetido, e os logs de execução duram 1 hora. A próxima execução retoma o que ficou.
- O Neon Free dá 100 CU-horas por projeto por mês e suspende o banco após 5 min ocioso. Pela conta aproximada, a cada 15 min só o agendador usaria cerca de 60 CU-horas; a cada 5 min, cerca de 180, acima da cota.

**Publicar.** Defina `CRON_SECRET` (16 caracteres ou mais, `openssl rand -base64 32`) nas variáveis de produção da Vercel **antes** do merge: o merge já ativa o agendamento. Some os outros projetos da equipe no limite de 5.000. Depois do deploy, confira que existe 1 agendamento (`vercel schedules list`) e que a primeira execução terminou (`vercel schedules executions list conciliar-pagamentos`).

**Desligar, sem deploy:** `vercel schedules disable conciliar-pagamentos`. O estado continua nos deploys seguintes; `vercel schedules enable` religa. As telas e o "conciliar agora" não dependem dele.

**Voltar o app:** o rollback restaura os agendamentos do deploy anterior e apaga o que ele não declara. Confira a lista depois. A migração fica: o app anterior não usa as tabelas novas.

**Evoluir:** a rota é a mesma em qualquer agendador. No Vercel Pro, basta mudar o `schedule` no `vercel.json` (o teste `tests/unit/schedule.test.ts` guarda os limites do plano e muda junto). Para usar outro (GitHub Actions, Upstash QStash, gatilhos do Neon), aponte-o para a rota com o segredo, informe o intervalo dele em `RECONCILE_EVERY_MINUTES` e desligue o da Vercel. A recomendação para a operação comercial é Vercel Pro e Neon pago, com 5 min.

## Delivery

O dono ou o gerente liga em Configurações, Delivery: taxa, ponto no mapa e distância máxima (em linha reta). O cliente pede pelo link `/delivery/<código>`, sem senha, e acompanha pelo mesmo aparelho por 24 horas. Quem tem a função Entregador entra direto em Entregas.

- A posição do entregador só é enviada com a tela dele aberta e o celular desbloqueado. Ela é apagada quando a entrega termina, volta ao balcão ou é cancelada.
- O mapa usa as imagens gratuitas do OpenStreetMap, sem garantia de serviço. O endereço delas fica só em `src/features/delivery/tiles.ts`.
- Pedido para pagar pelo celular não é confirmado **automaticamente** antes de pago. A equipe pode confirmar à mão, mesmo sem o pagamento.

## Conta por pessoa e cancelamento

Cada pessoa da mesa vê e paga a sua parte. Sem ninguém mexer, cada um paga o que pediu; a taxa de serviço segue o consumo.

- Dono, gerente, caixa e garçom dividem em Comandas, Dividir por pessoa: tudo por igual ou item por item. A divisão trava depois do primeiro pagamento e enquanto houver cobrança online dos últimos 10 minutos em andamento (com a proteção ligada, de qualquer idade).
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

- **Cartão sem resposta só é conciliado quando a busca acha o pedido.** O app procura a cobrança no Mercado Pago pela referência externa. Enquanto não achar, ou se houver duas ordens sem as duas aprovadas, o pagamento não entra na comanda. Com a proteção `desligada`, a mesma pessoa pode gerar um Pix, ou tentar outro cartão depois de 10 minutos, e pagar de novo. O formato da resposta da busca ainda não foi conferido no ambiente de teste do Mercado Pago.
- **Cobrança de uma conta do Mercado Pago que não está mais conectada não é consultada.**
- **Mesmo no nível `online`, a equipe ainda pode receber valor reservado (D2).** Ver [Proteção contra cobrança duplicada](#proteção-contra-cobrança-duplicada).
- **Com a proteção `desligada`, cartão em análise só bloqueia outro cartão de mesmo valor.** A mesma pessoa consegue abrir um Pix, ou um cartão de valor diferente.
- **Devolução feita no Mercado Pago:** o [aviso](#avisos-do-mercado-pago-webhook) dispara a consulta. Sem ele há uma conferência complementar limitada pelo agendador. A entrega por OAuth continua pendente de validação (NC-08). Sem dados válidos de devolução, o valor parcial requer conferência (NC-12).
- **O aviso consulta a ordem já ligada à cobrança,** mesmo que ele cite outra ordem da mesma referência.
- **Sem tela aberta:** confirmação automática e limpeza de dados pessoais dependem de alguém consultando. A conciliação também roda pelo agendador, com o intervalo e as falhas possíveis descritos em [Agendador da conciliação](#agendador-da-conciliação).
- **Parte dos logs de conta e login ainda descumpre a política de logs**, porque grava o objeto de erro inteiro: `src/auth/admin.ts`, `src/auth/sign-in.ts`, `src/app/senha/actions.ts` e `src/features/team/accounts.ts`.
- Sem sinal, só o cardápio da mesa já aberto antes reabre. Enviar pedido e usar as telas da equipe exige internet.
- Quem fotografa o QR pode pedir de longe até o QR ser trocado; o limite é de 5 pedidos em 5 minutos por sessão e 10 por mesa.
- Não há "esqueci a senha": o dono redefine a de quem não é dono, e o gerente, a de quem está abaixo dele. A senha do dono ainda não tem tela de redefinição.
- Cinco erros de senha bloqueiam o usuário por 15 minutos, inclusive se outra pessoa estiver errando de propósito.

## Recomendações futuras (não implementadas)

Nada desta lista existe no código:

- Antes de tratar o nível `completa` como definitivo, cumprir as 3 conferências do [portão de produção](#portão-de-produção).

1. Bloquear nova cobrança da mesma pessoa, por Pix ou cartão e de qualquer valor, enquanto houver cartão em análise ou sem resposta.
2. Fazer o aviso de outra ordem da mesma referência disparar a busca pela referência.
3. Adequar à política de logs as 8 chamadas que gravam o objeto inteiro.
4. Agendar confirmação automática e limpeza, sem depender de tela aberta.
5. Criar a redefinição de senha do dono.
6. Testar automaticamente que toda função `SECURITY DEFINER` confere permissão.
