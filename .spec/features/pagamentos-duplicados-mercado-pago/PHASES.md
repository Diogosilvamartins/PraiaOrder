# Phases: pagamentos-duplicados-mercado-pago

Gerado por /plan a partir de PLAN.md (SPEC v1.4) — view executável para `./ralph.sh .spec/features/pagamentos-duplicados-mercado-pago/PHASES.md`.

Antes de rodar, siga "Execução com o Ralph" e os passos P1 a P4 do PLAN.md. Rode uma fase por vez.

## Phase 1: Reprodução dos defeitos em testes

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos

Migration: sem migration. Esta fase só altera `tests/`. A tabela "Falhas esperadas da Fase 1" do PLAN.md define cada `it.fails`.
Rollback: reverter o commit; o app não muda.

- [ ] T01 — Servidor de teste com falhas, busca, cancelamento e barreira
      Arquivos: `tests/fake-mercado-pago.ts`
      Mudança: sem mudar o comportamento padrão, acrescentar resposta perdida com e sem ordem criada, 402 no reenvio, 409, 423, 429 com `Retry-After`, atraso, cartão em `action_required`, situações da tabela de estados, busca por `external_reference`, busca vazia, cancelamento e seus erros, estorno, contestação e barreira que segura a primeira resposta até a segunda requisição.
      Cobre: RNF-09, RNF-10, RNF-12
      Acceptance criteria: nenhum arquivo fora de `tests/` muda; o servidor escuta só em `127.0.0.1`.
      Testes: `tests/db/online-payment.test.ts` e `tests/e2e/online-payment.spec.ts` — continuam passando sem edição
- [ ] T02 — Falhas esperadas da cobrança online
      Arquivos: `tests/db/payment-duplicates.test.ts`, `tests/db/helpers.ts`
      Mudança: criar os `it.fails` H1a, H1b, H1c, H2a, H2b, D1, D3, D4, D5, D6, D8 e D9, cada um com teste irmão normal que prova o cenário. Criar `protectPayments(est)` vazia em `helpers.ts` e chamá-la nos casos que dependem da chave.
      Cobre: RNF-09, RNF-10
      Acceptance criteria: cada `it.fails` contém só a asserção final do defeito; a preparação fica fora dele; o nome cita o defeito e a fase que o converte.
      Testes: `tests/db/payment-duplicates.test.ts` — D3 usa a barreira e repete 20 vezes
- [ ] T03 — Falhas esperadas da equipe, da conta e do agendamento
      Arquivos: `tests/db/payment-duplicates.test.ts`, `tests/unit/schedule.test.ts`
      Mudança: criar os `it.fails` D2a, D2b, D2c, D7a, D7b, D10 e D12, com testes irmãos. Em D2c, comanda com pedidos de R$ 25,00 e R$ 15,00, Pix de R$ 40,00 em aberto, o de R$ 15,00 cancelado e venda nova de R$ 10,00 paga. D10 lê `vercel.json` e espera 1 agendamento.
      Cobre: RNF-09, RNF-10
      Acceptance criteria: 19 `it.fails` no total; `pnpm test` e `pnpm test:db` verdes; nenhum arquivo fora de `tests/` muda.
      Testes: `tests/db/payment-duplicates.test.ts`, `tests/unit/schedule.test.ts` — os próprios casos

## Phase 2: Estados, conta de origem e histórico

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: voltar o app; colunas e eventos ficam e são ignorados. Risco principal: confirmação de pagamento.

- [ ] T04 — Estados detalhados, conta de origem e histórico
      Arquivos: `db/migrations/20261227000001_charge_states.sql`, `tests/db/payment-states.test.ts`
      Mudança: acrescentar `state`, `mp_user_id`, `state_at` e `confirmed_state` em `online_charges`; criar `public.charge_events` só de inclusão; criar `private.move_charge`, que trava comanda e depois cobrança, mantém os 4 valores de `status` e grava 1 evento por transição. Redefinir `start_charge`, `charge_created`, `charge_paid`, `charge_failed` e `charge_ended` com a mesma assinatura e o mesmo efeito. `charge_ended` do app anterior deixa `state` nulo. Preencher linhas existentes e obter a conta de origem do `audit_log`; sem prova, nula.
      Cobre: RF-14, RF-19, RF-24, RNF-03, RNF-04, RNF-05
      Acceptance criteria: `creating` com mais de 60 s é lido como incerto; aprovado não regride; confirmações repetidas, simultâneas e tardias deixam 1 pagamento; consulta sem mudança não gera evento.
      Testes: `tests/db/payment-states.test.ts` — transições válidas e inválidas, evento sem dado sensível e não alterável, linhas no formato antigo
- [ ] T05 — Teste de compatibilidade com o app anterior
      Arquivos: `tests/db/payment-compat.test.ts`
      Mudança: chamar as funções com as assinaturas e a sequência do app anterior e fixar as respostas de hoje.
      Cobre: RNF-03, RNF-14
      Acceptance criteria: nenhuma coluna removida ou renomeada; respostas iguais às atuais com a chave ausente.
      Testes: `tests/db/payment-compat.test.ts` — criar, registrar ordem, consultar, confirmar, encerrar, receber, entregar e vender

## Phase 3: Envio sem prova e liberação por prova

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos

Migration: sem migration.
Rollback: voltar o app; reaparecem D4, D5 e D6. Risco: Pix com erro 500 aparece em uso para outras pessoas por até 10 min.

- [ ] T06 — Mapa único de situações e erros do Mercado Pago
      Arquivos: `src/features/online-payment/mercado-pago.ts`, `src/features/online-payment/order-state.ts`, `tests/unit/order-state.test.ts`
      Mudança: função pura que converte `status` e `status_detail` no estado da SPEC, com par desconhecido virando incerto, usada por Pix, cartão e consulta. `MercadoPagoError` leva `status` e `retryAfter`. Corpo ilegível em 200 ou 201 é erro sem prova. `partially_refunded` e `charged_back` sem pagamento ficam incertos até a T28.
      Cobre: RF-09, RF-12, RF-16
      Acceptance criteria: cartão em `action_required` é em análise; mensagens de erro não levam token, documento, e-mail nem código Pix.
      Testes: `tests/unit/order-state.test.ts` — uma linha por par da tabela, inclusive `canceled_transaction` e par desconhecido
- [ ] T07 — Envio sem prova vira incerto e prova libera na hora
      Arquivos: `src/features/online-payment/charges.ts`, `src/app/mesa/pay.tsx`, `tests/db/payment-states.test.ts`, `tests/db/payment-duplicates.test.ts`, `tests/db/online-payment.test.ts`
      Mudança: usar `private.move_charge` e a tabela "Resposta ao envio"; retirar o reenvio imediato do cartão; encerrar na mesma consulta quando houver prova; Pix incerto responde `unknown`, com texto que não fala só de cartão. Converter D4, D5 e D6 em `it`, sem mudar asserções.
      Cobre: RF-09, RF-12, RF-13, RF-14, RF-16, RNF-06, RNF-11
      Acceptance criteria: resposta sem prova mantém a cobrança não resolvida; tentativa encerrada antes do envio permite nova cobrança; logs sem dado sensível.
      Testes: `tests/db/payment-states.test.ts` — uma linha por resposta ao envio; `tests/db/online-payment.test.ts` — Pix com 500 responde `unknown` e a nova tentativa é aceita com a chave desligada

## Phase 4: Busca pela referência e intervalos

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: voltar o app; cartão sem resposta volta a não ser conciliado. Formato inesperado da busca nunca libera valor.

- [ ] T08 — Seleção de cobranças com intervalo progressivo
      Arquivos: `db/migrations/20261227000002_charge_claims.sql`, `tests/db/payment-search.test.ts`
      Mudança: acrescentar `retry_at` e `checked_ok_at`; criar `public.charge_orders`, `private.claim_unresolved`, `private.charge_checked` e `private.charge_found`. Intervalo igual ao maior entre 6 s, 1/50 da idade e `retry_at`; só cobranças da conta conectada que as gerou. Novo índice para as não resolvidas. `claim_charges` continua igual.
      Cobre: RF-10, RF-16, RF-22, RF-24, RF-39, RNF-05, RNF-08
      Acceptance criteria: a mesma cobrança não é devolvida 2 vezes em menos de 6 s, somando chamadas simultâneas.
      Testes: `tests/db/payment-search.test.ts` — intervalo por idade, `Retry-After`, conta trocada, outro estabelecimento
- [ ] T09 — Busca pela referência e conciliação por estabelecimento
      Arquivos: `src/features/online-payment/mercado-pago.ts`, `src/features/online-payment/charges.ts`, `src/features/online-payment/account.ts`, `tests/db/payment-search.test.ts`
      Mudança: criar `searchOrders` com período de até 30 dias; `reconcile` consulta por id ou pela referência, agrupa por estabelecimento e usa a chave de cada um. Aceitar só referência e valor iguais; busca vazia não muda estado; tratar duas ordens conforme RF-10. Formato inesperado conta como falha.
      Cobre: RF-10, RF-11, RF-12, RF-14, RF-16, RF-20, RNF-02, CT-04
      Acceptance criteria: cartão sem resposta e cobrado entra na comanda 1 vez na primeira conciliação que acha a ordem; falha de um estabelecimento não impede o outro.
      Testes: `tests/db/payment-search.test.ts` — cartão e Pix achados, valor ou referência diferente, buscas vazias, 500, timeout, 429, duas ordens, duas chaves
- [ ] T10 — Conciliação do delivery incerto e fim do defeito H1a
      Arquivos: `src/app/delivery/[code]/[orderId]/estado/route.ts`, `tests/db/payment-duplicates.test.ts`, `README.md`, `docs/agents/domain_rules.md`
      Mudança: disparar a conciliação do delivery mesmo sem cobrança visível; converter H1a em `it`; atualizar o limite conhecido do cartão sem resposta.
      Cobre: RF-10, RF-16, RNF-11
      Acceptance criteria: cobrança incerta do delivery é consultada quando a tela consulta o estado.
      Testes: `tests/db/payment-duplicates.test.ts` — H1a; `tests/db/delivery.test.ts` — continua verde

## Phase 5: Cálculo dos valores e chave desligada

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: nada a voltar no app; nenhuma função atual usa o cálculo ainda.

- [ ] T11 — Cálculo único dos valores e chave desligada
      Arquivos: `db/migrations/20261227000003_tab_money.sql`, `tests/db/tab-money.test.ts`, `tests/db/helpers.ts`
      Mudança: criar `private.tab_money(comanda)` com total, pago, devolvido, reservado, disponível, saldo por estorno, pendente, prejuízo, cortesia e excedente; campos sem origem valem 0. Criar `public.payment_protection` e `private.protected(est)`, sem função que ligue a chave. `protectPayments` grava essa linha nos testes.
      Cobre: RF-01, RF-07, RF-24, RF-41, RNF-05
      Acceptance criteria: reservado soma toda cobrança não resolvida, de qualquer sessão e idade; nenhuma função atual usa a chave; `payment-compat.test.ts` fica verde.
      Testes: `tests/db/tab-money.test.ts` — cobranças de 11 min e 24 h, disponível nunca negativo, estabelecimento novo desligado

## Phase 6: Prazo e conciliação sob demanda

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos
3. `.spec/features/pagamentos-duplicados-mercado-pago/openapi.yaml` — `POST /e/{establishmentId}/pagamentos/acao`, tipo `reconcile`

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: voltar o app remove a rota. Risco: excesso de consultas, limitado no banco.

- [ ] T12 — Prazo de resolução manual e lista de casos
      Arquivos: `db/migrations/20261227000004_charge_deadline.sql`, `tests/db/payment-deadline.test.ts`
      Mudança: criar `private.needs_decision`, calculada na leitura pela tabela de RF-17; `public.payment_cases(est)` para dono e gerente; `public.claim_now(est, cobrança)`, que ignora o intervalo progressivo, mas respeita 6 s e `Retry-After`. Gravar 1 evento na primeira vez em que a marca é observada.
      Cobre: RF-17, RF-19, RF-24, RF-42, RNF-05
      Acceptance criteria: nenhum prazo vencido muda estado nem libera valor.
      Testes: `tests/db/payment-deadline.test.ts` — os 3 prazos, consulta não reinicia prazo, incerto que passa a em análise, sem chave de acesso válida
- [ ] T13 — Conciliar agora
      Arquivos: `src/features/online-payment/resolve.ts`, `src/features/online-payment/charges.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `tests/db/payment-deadline.test.ts`
      Mudança: criar a rota no formato dos handlers JSON da equipe e o tipo `reconcile`, que devolve consultadas, resolvidas e falhas.
      Cobre: RF-42, RF-24, RNF-08
      Acceptance criteria: não chama a Vercel; pedido simultâneo deixa 1 pagamento e 1 evento por transição.
      Testes: `tests/db/payment-deadline.test.ts` — papéis recusados, cobrança de outro estabelecimento, toques repetidos, disputa com a tela

## Phase 7: Cancelamento de Pix

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos
3. `.spec/features/pagamentos-duplicados-mercado-pago/openapi.yaml` — rotas `pagar/cancelar` e tipo `cancel-pix`

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: voltar o app remove as rotas. Risco: a API não aceitar cancelar Pix; a reserva permanece.

- [ ] T14 — Pedido de cancelamento de Pix no banco
      Arquivos: `db/migrations/20261227000005_pix_cancel.sql`, `tests/db/pix-cancel.test.ts`
      Mudança: criar `public.charge_cancels` com chave de idempotência própria e valores antes e depois; `private.begin_pix_cancel` para o cliente, `public.begin_pix_cancel` para dono, gerente, caixa e garçom, e `private.finish_pix_cancel`. Com a chave desligada, cliente e equipe recebem `stale`; a tentativa da decisão manual usa entrada interna própria.
      Cobre: RF-25, RF-24, RF-41, RF-45, RNF-05
      Acceptance criteria: pedido recusado não gera chamada ao Mercado Pago; 2 pedidos simultâneos usam a mesma tentativa; o resultado é gravado inclusive na falha.
      Testes: `tests/db/pix-cancel.test.ts` — entregador, cozinha, bar, outra sessão e outro estabelecimento recusados; cartão e Pix sem ordem recusados
- [ ] T15 — Cancelamento da ordem no Mercado Pago
      Arquivos: `src/features/online-payment/mercado-pago.ts`, `src/features/online-payment/cancel.ts`, `tests/db/pix-cancel.test.ts`
      Mudança: criar `cancelOrder` e o fluxo começar, chamar fora de transação e concluir. Cancelada, expirada ou recusada libera; `order_already_canceled` leva a consulta; demais erros mantêm a reserva; crédito encontrado registra o pagamento e responde `paid`.
      Cobre: RF-25, RF-14, RF-16, RNF-02, RNF-06, RNF-12, CT-05
      Acceptance criteria: nenhum valor é liberado sem confirmação; o app não cancela Pix sozinho por tempo.
      Testes: `tests/db/pix-cancel.test.ts` — cada resposta, Pix pago durante o cancelamento, cliente e funcionário ao mesmo tempo
- [ ] T16 — Rotas de cancelamento do cliente e da equipe
      Arquivos: `src/app/mesa/pagar/cancelar/route.ts`, `src/app/delivery/[code]/[orderId]/pagar/cancelar/route.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `src/features/online-payment/resolve.ts`, `src/middleware.ts`, `tests/db/pix-cancel.test.ts`
      Mudança: criar as 2 rotas do cliente com os resultados de CT-07 e o tipo `cancel-pix`; incluir `/mesa/pagar/cancelar` nos caminhos públicos.
      Cobre: RF-25, CT-07, RF-24
      Acceptance criteria: o corpo do cliente não aceita valor nem id de cobrança.
      Testes: `tests/db/pix-cancel.test.ts` — origem diferente recebe 403; resultados `ok`, `paid`, `waiting`, `stale` e `session`

## Phase 8: Resolução manual e conta conectada

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos
3. `.spec/features/pagamentos-duplicados-mercado-pago/openapi.yaml` — tipo `resolve`

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: voltar o app tira a ação de decidir; a proteção da conta continua no banco. Risco: decisão errada, com registro e acompanhamento de 30 dias.

- [ ] T17 — Decisão manual, registro e proteção da conta conectada
      Arquivos: `db/migrations/20261227000006_charge_resolution.sql`, `tests/db/payment-resolve.test.ts`
      Mudança: criar `public.money_actions` só de inclusão com os campos de RF-45, `private.safe_text` e `public.resolve_charge`: exige a marca, responde `in_review` se a última situação confirmada for em análise, exige cancelamento com resultado para Pix aberto, "cobrado" registra 1 pagamento e "não cobrado" libera e segue consultável por 30 dias. `remove_payment_account` e `save_payment_account` com outra conta respondem `pix_open` com cobrança não resolvida ou em acompanhamento.
      Cobre: RF-18, RF-19, RF-22, RF-24, RF-40, RF-45, RNF-05, CT-06
      Acceptance criteria: valores antes e depois são lidos na mesma transação; o registro não pode ser alterado nem apagado; a decisão não reabre comanda.
      Testes: `tests/db/payment-resolve.test.ts` — papéis, textos inválidos, 2 decisões simultâneas, decisão contra crédito, crédito no 29º dia, reconexão da mesma conta
- [ ] T18 — Fluxo de decisão no app e fim de D7
      Arquivos: `src/features/online-payment/resolve.ts`, `src/features/online-payment/account.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `src/app/mercado-pago/retorno/route.ts`, `src/features/messages.ts`, `tests/db/payment-resolve.test.ts`, `tests/db/payment-duplicates.test.ts`
      Mudança: tipo `resolve` consulta, tenta cancelar se for Pix aberto e só então decide; prova nova responde `stale`. Mostrar `pix_open` ao conectar outra conta, sem prometer 30 minutos. Converter D7a e D7b em `it`.
      Cobre: RF-18, RF-22, RNF-11, RNF-12, RNF-16, CT-06
      Acceptance criteria: nenhuma decisão é gravada antes do resultado da consulta ou da falha dela.
      Testes: `tests/db/payment-resolve.test.ts` — prova vence a decisão, consulta que falha, `in_review` com o Mercado Pago fora do ar

## Phase 9: Tela Pagamentos e aviso

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: voltar o app; o aviso aparece com texto genérico até a cobrança ser resolvida.

- [ ] T19 — Aviso de cobrança a resolver
      Arquivos: `db/migrations/20261227000007_payment_alert.sql`, `src/features/push/input.ts`, `tests/db/payment-deadline.test.ts`, `tests/unit/push.test.ts`
      Mudança: `public.staff_feed` ganha 1 chave `resolver:<cobrança>` para dono e gerente enquanto a marca existir, também em `rev`. Texto do push sem nome, mesa ou valor.
      Cobre: UI-05, RF-17, RF-24
      Acceptance criteria: a mesma cobrança mantém 1 chave estável, que some ao resolver.
      Testes: `tests/db/payment-deadline.test.ts` — caixa, garçom e entregador não recebem; `tests/unit/push.test.ts` — texto do aviso
- [ ] T20 — Tela Pagamentos: conciliar e decidir
      Arquivos: `src/app/e/[establishmentId]/pagamentos/page.tsx`, `src/app/e/[establishmentId]/pagamentos/cases.tsx`, `src/app/e/[establishmentId]/pagamentos/use-money.ts`, `src/auth/permissions.ts`, `src/features/panel/nav.ts`, `tests/unit/permissions.test.ts`, `tests/e2e/payments.spec.ts`
      Mudança: tela só para dono e gerente, com casos, histórico, "Conciliar agora" e decisão. Mostrar valores antes e depois, pedir confirmação, justificativa e evidência, avisar para não digitar cartão nem documento e explicar por que "não cobrado" não aparece em análise.
      Cobre: UI-04, UI-05, RF-18, RF-42
      Acceptance criteria: funciona em celular e não mostra código Pix, token ou documento.
      Testes: `tests/e2e/payments.spec.ts` — dono decide; garçom não vê a área e recebe 404

## Phase 10: Pendência e liberação da mesa

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos
3. `.spec/features/pagamentos-duplicados-mercado-pago/openapi.yaml` — tipo `release-tab`

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: voltar o app; comandas liberadas aparecem como fechadas comuns e a pendência fica guardada. Risco: comanda liberada parecer paga.

- [ ] T21 — Pendência financeira e liberação da mesa
      Arquivos: `db/migrations/20261227000008_tab_debts.sql`, `tests/db/tab-debts.test.ts`
      Mudança: criar `public.tab_debts`, `public.tab_debt_moves` e `public.release_tab(comanda, justificativa, evidência opcional)`, que exige cobrança não resolvida e disponível zero, encerra a comanda, as sessões e deixa a mesa livre, e não "Paga". Crédito posterior reduz a pendência na mesma transação. `reopen_tab` responde `stale` com pendência; `session_paid` e `session_receipt` não tratam comanda liberada como paga; `list_tabs` identifica a pendência mesmo depois de 12 h.
      Cobre: RF-27, RF-28, RF-24, RF-45, RNF-05, UI-09
      Acceptance criteria: a liberação não altera itens, consumo nem estoque; pedido novo na mesa abre outra comanda.
      Testes: `tests/db/tab-debts.test.ts` — próxima ocupação limpa, crédito tardio na original, recusa com valor disponível, registro "sem evidência"
- [ ] T22 — Ação de liberar mesa
      Arquivos: `src/features/online-payment/resolve.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `src/features/service/staff.ts`, `tests/db/tab-debts.test.ts`, `tests/db/floor.test.ts`
      Mudança: criar o tipo `release-tab` e tipar a pendência em `listTabs`.
      Cobre: RF-27, CT-06
      Acceptance criteria: responde só `ok`, `stale`, `forbidden` ou `bad`.
      Testes: `tests/db/tab-debts.test.ts` — papéis recusados, justificativa vazia, liberação simultânea a crédito e a pedido novo

## Phase 11: Baixa classificada e recuperação

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos
3. `.spec/features/pagamentos-duplicados-mercado-pago/openapi.yaml` — tipos `write-off` e `receive-debt`

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: voltar o app; baixas registradas ficam sem ação disponível. Risco: classificação trocada, corrigida por reversão.

- [ ] T23 — Baixa classificada e recuperação no banco
      Arquivos: `db/migrations/20261227000009_debt_outcomes.sql`, `tests/db/debt-outcomes.test.ts`
      Mudança: criar `public.write_off_debt`, com classificação `prejuízo` ou `cortesia` obrigatória e imutável, e `public.receive_debt`, só para dono e gerente, até o valor em aberto ou baixado como prejuízo; cortesia recusa. Crédito tardio reduz a classificação original e é marcado como recuperação. Acrescentar `payments.settled_at` e preencher prejuízo e cortesia em `tab_money`.
      Cobre: RF-43, RF-44, RF-45, RF-24, RNF-05
      Acceptance criteria: a baixa não cria pagamento, não altera a comanda e não soma cortesia a prejuízo em nenhum campo.
      Testes: `tests/db/debt-outcomes.test.ts` — sem classificação, 2 baixas simultâneas, recuperação parcial, 2 recuperações simultâneas, crédito tardio em cada classificação, estoque, consumo, custo e comissão iguais
- [ ] T24 — Ações de baixa e recuperação
      Arquivos: `src/features/online-payment/resolve.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `tests/db/debt-outcomes.test.ts`, `tests/db/online-payment.test.ts`
      Mudança: criar os tipos `write-off` e `receive-debt`, com classificação sem valor padrão.
      Cobre: RF-43, RF-44, RNF-12, CT-06
      Acceptance criteria: classificação ausente ou diferente responde `bad`.
      Testes: `tests/db/debt-outcomes.test.ts` — baixa concorrente ao crédito; crédito tardio por 2 disparos gera 1 recuperação

## Phase 12: Excedente e destinação autorizada

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos
3. `.spec/features/pagamentos-duplicados-mercado-pago/openapi.yaml` — tipo `resolve-excess`

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: voltar o app; se `tab_totals` falhar, nova migration com a definição anterior. Risco: deadlock ou total errado.

- [ ] T25 — Excedente, destinação autorizada e travas do cancelamento
      Arquivos: `db/migrations/20261227000010_tab_excess.sql`, `tests/db/tab-excess.test.ts`
      Mudança: criar `public.tab_excess`, `public.tab_excess_moves`, `public.payment_returns`, `private.sync_excess` e `public.resolve_excess`. No máximo 1 excedente aberto por comanda, mais um próprio para cada segunda ordem aprovada. `private.tab_totals` mantém a forma e desconta o devolvido. `cancel_order`, `decide_cancel`, `reject_order` e `set_tab_service` travam a comanda na ordem fixa, sem mudar permissões nem respostas.
      Cobre: RF-30, RF-31, RF-32, RF-45, RF-24, RNF-01, RNF-05
      Acceptance criteria: nenhuma opção retém valor sem autorização; excedente não entra em gorjeta, taxa ou comissão.
      Testes: `tests/db/tab-excess.test.ts` — dinheiro e cartão tardio, cancelamento com cartão em análise, devolução parcial, destinação sem autorização, consumo novo, cancelamento simultâneo a cobrança e recebimento
- [ ] T26 — Ação de excedente e aviso antes de cancelar
      Arquivos: `src/features/online-payment/resolve.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `src/app/e/[establishmentId]/pedidos/detail.tsx`, `src/features/orders/board.ts`, `tests/db/tab-excess.test.ts`
      Mudança: criar o tipo `resolve-excess`; antes de confirmar cancelamento de pedido em comanda com cobrança não resolvida ou paga, avisar que pode haver valor a devolver.
      Cobre: RF-30, RF-32, CT-06
      Acceptance criteria: nenhuma destinação vem sugerida; 0 deadlocks em 100 repetições de cancelamento contra pagamento.
      Testes: `tests/db/tab-excess.test.ts` — papéis e campos recusados, repetição de corrida

## Phase 13: Estorno, contestação e saldo por estorno

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: voltar o app; o saldo volta a aparecer somado em "Falta". NC-12 está aberta: valor ausente fica "a conferir".

- [ ] T27 — Estorno, contestação e saldo por estorno
      Arquivos: `db/migrations/20261227000011_payment_returns.sql`, `tests/db/payment-returns.test.ts`
      Mudança: ampliar `payment_returns`; criar `public.charge_disputes`, `private.charge_returned` e `private.charge_disputed`, idempotentes. Acrescentar `tabs.refund_due_cents`: cresce só com a parte da devolução que virou dívida, cancelamento abate primeiro esse saldo e recebimento cobre primeiro o consumo não pago. `tab_people` desconta a devolução de quem pagou. Comanda encerrada não reabre e gera pendência só do que passar do excedente. `release_tab` aceita saldo por estorno; `list_tabs` o devolve em separado. Estorno confirmado absorve devolução manual feita no Mercado Pago.
      Cobre: RF-15, RF-27, RF-31, RF-32, RF-35, RF-24, RNF-05
      Acceptance criteria: estorno nunca apaga pagamento, reabre comanda, cria cobrança nem altera itens ou estoque; estorno parcial sem valor confirmado não muda saldo.
      Testes: `tests/db/payment-returns.test.ts` — exemplos numéricos de RF-15 e RF-27, avisos repetidos, consumo cancelado nas 2 ordens, estorno concorrente a recebimento
- [ ] T28 — Estorno na conciliação e fim de D12
      Arquivos: `src/features/online-payment/charges.ts`, `src/features/online-payment/order-state.ts`, `tests/db/payment-returns.test.ts`, `tests/db/payment-duplicates.test.ts`, `tests/unit/order-state.test.ts`
      Mudança: ligar `refunded`, `partially_refunded` e `charged_back` às funções da T27. Ordem já estornada sem pagamento encerra sem criar pagamento; estorno parcial sem pagamento registra o valor original. Isolar a leitura do valor devolvido em função que devolve nulo até NC-12. `settled` e `reimbursed` ficam "concluída, resultado a conferir". Converter D12 em `it`.
      Cobre: RF-15, RF-35, RNF-11
      Acceptance criteria: valor ausente gera caso "a conferir" e não muda saldo; contestação em andamento não muda saldo.
      Testes: `tests/db/payment-returns.test.ts` — pendente que aparece parcialmente estornada, contestação em andamento

## Phase 14: Reversão de decisões

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos
3. `.spec/features/pagamentos-duplicados-mercado-pago/openapi.yaml` — tipo `revert`

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: voltar o app remove só a ação. Risco: pagamento duplicado depois da reversão.

- [ ] T29 — Reversão de decisões no banco
      Arquivos: `db/migrations/20261227000012_action_revert.sql`, `tests/db/payment-revert.test.ts`
      Mudança: criar `public.revert_action(ação, motivo, evidência)` para decisão de cobrança, baixa e desfecho de excedente. Reverter "cobrado" anula o pagamento sem apagar e volta a reservar; crédito posterior reativa a mesma linha. Reverter "não cobrado" volta a reservar. Reverter baixa reabre o valor não recuperado. Comanda fechada não reabre e ganha pendência.
      Cobre: RF-33, RF-43, RF-45, RF-24, RNF-05
      Acceptance criteria: o registro original permanece; só o efeito daquela decisão é desfeito; crédito confirmado pelo Mercado Pago não é reversível.
      Testes: `tests/db/payment-revert.test.ts` — cada tipo, crédito depois da reversão, reversão dupla, correção de classificação com 3 ações no histórico
- [ ] T30 — Ação de reverter
      Arquivos: `src/features/online-payment/resolve.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `tests/db/payment-revert.test.ts`
      Mudança: criar o tipo `revert`.
      Cobre: RF-33, CT-06
      Acceptance criteria: exatamente 1 pagamento válido depois de reversão e crédito.
      Testes: `tests/db/payment-revert.test.ts` — papéis recusados, reversão concorrente ao crédito

## Phase 15: Tela de pendências e excedentes

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos

Migration: sem migration.
Rollback: voltar o app; dados preservados.

- [ ] T31 — Tela de pendências e excedentes
      Arquivos: `src/app/e/[establishmentId]/pagamentos/page.tsx`, `src/app/e/[establishmentId]/pagamentos/debts.tsx`, `src/app/e/[establishmentId]/pagamentos/excess.tsx`, `src/app/e/[establishmentId]/pagamentos/cases.tsx`, `tests/e2e/payments.spec.ts`
      Mudança: listar pendências, baixadas e excedentes com valor, idade, histórico e ações. A baixa pede a classificação na mesma tela, sem opção marcada, e explica a diferença. Recuperação só no prejuízo. Destinação avisa que nome e WhatsApp não são autorização. Incluir reverter nos casos de cobrança.
      Cobre: UI-04, UI-09, RF-32, RF-33, RF-43
      Acceptance criteria: cada ação mostra valores antes e depois e pede confirmação; a baixa diz que o valor não conta como recebido.
      Testes: `tests/e2e/payments.spec.ts` — baixa como prejuízo e como cortesia, devolução, reversão
- [ ] T32 — Comandas com pendência e botão de liberar
      Arquivos: `src/app/e/[establishmentId]/comandas/page.tsx`, `src/app/e/[establishmentId]/comandas/release.tsx`, `tests/e2e/payments.spec.ts`
      Mudança: identificar comanda encerrada com pendência e oferecer "Liberar com pendência" a dono e gerente, com justificativa obrigatória e evidência opcional.
      Cobre: UI-09, RF-27, RF-28
      Acceptance criteria: a tela não sugere cancelar item para dar cortesia.
      Testes: `tests/e2e/payments.spec.ts` — mesa liberada recebe nova ocupação sem dados da anterior

## Phase 16: Parcela e reserva online

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos
3. `.spec/features/pagamentos-duplicados-mercado-pago/openapi.yaml` — rotas `pagar`, campo `key`

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: desligar a chave e depois voltar o app; reaparecem H1b, H1c, H2, D1, D3, D8 e D9. Risco: bloqueio indevido.

- [ ] T33 — Parcela persistente e reserva online
      Arquivos: `db/migrations/20261227000013_payment_intents.sql`, `tests/db/payment-intents.test.ts`
      Mudança: criar `public.payment_intents` e `public.payment_intent_sessions`; acrescentar `intent_id` e `request_key` em `online_charges`, com índices únicos parciais só para linhas criadas com a chave ligada. `start_charge` ganha `key` opcional e, com a chave ligada, aceita só o disponível, responde `changed` ou `waiting` antes de gravar, devolve o mesmo Pix, bloqueia sessões da parcela e considera cobranças sem parcela da mesma sessão. `split_locked` trava enquanto houver cobrança não resolvida. `customer_tab`, `delivery_track` e `customer_feed` ganham campos novos sem mudar os atuais.
      Cobre: RF-01, RF-02, RF-03, RF-04, RF-05, RF-07, RF-08, RF-23, RF-26, RF-41, RF-24, RNF-01, RNF-05, CT-06
      Acceptance criteria: com a chave desligada, `payment-compat.test.ts` fica verde; a parcela sobrevive ao fim da sessão.
      Testes: `tests/db/payment-intents.test.ts` — cartão nos 3 estados com e sem marca contra 4 pedidos novos, `key` repetida e em outra sessão, troca de meio e de valor, identificador de outra comanda
- [ ] T34 — Chave do pedido e resultado repetível no app
      Arquivos: `src/features/online-payment/charges.ts`, `src/features/customer/session.ts`, `src/features/delivery/types.ts`, `src/features/delivery/delivery.ts`, `tests/db/payment-intents.test.ts`
      Mudança: aceitar `key` nos 2 tipos e devolver o resultado da cobrança original; tipar os campos novos do banco.
      Cobre: RF-08, RNF-02, RNF-12, CT-03
      Acceptance criteria: pedido sem `key` continua aceito; `key` com meio ou valor diferente responde `invalid`.
      Testes: `tests/db/payment-intents.test.ts` — cartão parcial aprovado com resposta perdida; servidor parado por 5 s não impede outra sessão de travar a comanda
- [ ] T35 — Corridas e conversão de H1b, H1c, H2, D1, D3, D8 e D9
      Arquivos: `tests/db/payment-intents.test.ts`, `tests/db/payment-duplicates.test.ts`, `tests/db/online-payment.test.ts`
      Mudança: cobrir 10 pedidos simultâneos só Pix, só cartão e misturados, na mesma sessão e em sessões independentes. Converter os 8 `it.fails` em `it`, sem mudar asserções. Repetir com a chave ligada os testes atuais que a SPEC lista como conflitantes.
      Cobre: RF-02, RF-03, RF-05, RF-23, RNF-01, RNF-11, RNF-12
      Acceptance criteria: nunca há pago líquido + reservado acima do total por cobrança nova; a corrida dá o mesmo resultado em 20 repetições.
      Testes: `tests/db/payment-intents.test.ts`, `tests/db/payment-duplicates.test.ts` — os casos acima

## Phase 17: Código de vínculo

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos
3. `.spec/features/pagamentos-duplicados-mercado-pago/openapi.yaml` — `POST /mesa/pagar/vinculo`

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: desligar a chave ou voltar o app; a parcela continua com a sessão original. Risco: quem conhece o identificador esgota as 5 tentativas; o aparelho original gera outro código.

- [ ] T36 — Código de vínculo com limites atômicos
      Arquivos: `db/migrations/20261227000014_intent_links.sql`, `tests/db/payment-link.test.ts`
      Mudança: criar `private.intent_codes`, `private.intent_code_tries`, `private.new_intent_code` e `private.use_intent_code`. Contar a tentativa, validar e vincular na mesma transação e devolver resultado sem lançar exceção, com falha inesperada contida em bloco interno, para a contagem ficar gravada. Travas na ordem comanda, sessão, parcela e código. Limites: 5 erros por código, fixo; 10 tentativas por sessão e 15 erros por parcela em 10 min, em uma só função de parâmetros. Cancelamento e leituras do cliente aceitam a sessão vinculada, só com dados daquela parcela.
      Cobre: RF-46, RF-25, RF-24, RNF-05, RNF-12
      Acceptance criteria: código errado, vencido, usado, invalidado e de outra comanda têm a mesma resposta; o banco guarda só o hash; a contagem permanece após recusa.
      Testes: `tests/db/payment-link.test.ts` — 2 apresentações simultâneas em 100 repetições, 10 erros simultâneos contam 5, acerto contra a 5ª falha, 11 tentativas da sessão, 15 erros da parcela, 2 gerações simultâneas, validade
- [ ] T37 — Rota do código de vínculo
      Arquivos: `src/app/mesa/pagar/vinculo/route.ts`, `src/features/online-payment/link.ts`, `src/middleware.ts`, `tests/db/payment-link.test.ts`
      Mudança: gerar identificador e 128 bits com `randomBytes`, enviar ao banco só o hash e responder `ok`, `invalid`, `session` ou `too_many`. Tornar o caminho público no middleware.
      Cobre: RF-46, CT-08, RNF-06
      Acceptance criteria: quem apresenta recebe `too_many` só pelo limite da sessão; no limite da parcela, recebe `invalid`, e quem gera recebe `too_many`; a resposta não diz quantas tentativas restam.
      Testes: `tests/db/payment-link.test.ts` — origem, sessão, corpo inválido e log sem código

## Phase 18: Telas do cliente

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos
3. `.spec/features/pagamentos-duplicados-mercado-pago/openapi.yaml` — respostas de `pagar`, `cancelar` e `vinculo`

Migration: sem migration.
Rollback: voltar o app; o banco continua recusando e a tela antiga mostra mensagem genérica. Risco: cliente sem saída na tela.

- [ ] T38 — Telas do cliente sem segunda cobrança
      Arquivos: `src/app/mesa/pay.tsx`, `src/app/mesa/bill.tsx`, `src/app/mesa/page.tsx`, `src/app/delivery/[code]/[orderId]/tracking.tsx`, `tests/e2e/uncertain-payment.spec.ts`, `tests/e2e/online-payment.spec.ts`
      Mudança: enviar `key` e trocá-la após recusa definitiva. Mostrar incerto, em análise e resolução manual sem opção de pagar online. Voltar do cartão em análise não reabre opções; voltar do Pix pede confirmação e cancela. Mostrar disponível como limite e sugestão, aviso de outro pagamento sem dizer quem, e motivos diferentes para recusado e expirado. Com a chave desligada, manter o caminho atual.
      Cobre: UI-01, UI-02, UI-06, UI-07, UI-10, RF-04, RF-08, RF-25, RNF-16
      Acceptance criteria: após recarregar, o aviso continua e não há botão Pix nem Cartão; nenhum texto promete prazo de confirmação.
      Testes: `tests/e2e/uncertain-payment.spec.ts` — recarregar, cancelamento não confirmado, R$ 20,01 recusado com R$ 20,00 disponíveis
- [ ] T39 — Continuar em outro aparelho
      Arquivos: `src/app/mesa/link-device.tsx`, `src/app/mesa/pay.tsx`, `src/app/mesa/bill.tsx`, `tests/e2e/uncertain-payment.spec.ts`
      Mudança: mostrar o código com validade e opção de gerar outro, avisando que o anterior deixa de valer; aceitar o código no segundo aparelho; informar código invalidado por erros e limite da parcela.
      Cobre: UI-11, UI-07, RF-46
      Acceptance criteria: o código não aparece em endereço enviado ao servidor.
      Testes: `tests/e2e/uncertain-payment.spec.ts` — segundo aparelho vincula, vê só a parcela e não cobra de novo

## Phase 19: Recebimento presencial e entrega

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos
3. `.spec/features/pagamentos-duplicados-mercado-pago/openapi.yaml` — `acao`, `pdv/acao` e tipo `deliver-with-debt`

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: desligar a chave restaura as regras; depois, voltar o app. Reaparece D2.

- [ ] T40 — Recebimento presencial até o disponível e exceção da entrega
      Arquivos: `db/migrations/20261227000015_counter_payments.sql`, `tests/db/counter-payments.test.ts`
      Mudança: com a chave ligada, `add_payment` responde `bad` acima do disponível, `pdv_sale` recusa a venda inteira com `reserved` e `delivery_step('done')` responde `pending_online` com cobrança não resolvida. Criar `public.deliver_with_debt`, só para dono e gerente, por cobrança não resolvida ou saldo por estorno. `delivery_board` e `pdv_view` ganham disponível, saldo por estorno e Pix cancelável, sem o código.
      Cobre: RF-06, RF-07, RF-29, RF-41, RF-45, RF-24, RNF-05, CT-06
      Acceptance criteria: a exceção da entrega nasce na mesma migration que o bloqueio; com a chave desligada, regras atuais.
      Testes: `tests/db/counter-payments.test.ts` — R$ 10,00 aceito e R$ 10,01 recusado para os 4 papéis, venda recusada sem pedido gravado, entrega autorizada com registro
- [ ] T41 — Resultados no app, corridas e conversão de D2
      Arquivos: `src/features/service/staff.ts`, `src/features/pdv/types.ts`, `src/features/online-payment/resolve.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `tests/db/counter-payments.test.ts`, `tests/db/payment-duplicates.test.ts`, `tests/db/online-payment.test.ts`
      Mudança: tipar `pending_online` e `reserved`; criar o tipo `deliver-with-debt`; converter D2a, D2b e D2c em `it`; separar por situação da chave o teste do Pix que cai depois de a comanda fechar.
      Cobre: RF-06, RF-29, RNF-01, RNF-11, RNF-12
      Acceptance criteria: em 100 repetições simultâneas de cobrança online e recebimento presencial, 0 casos acima do total e 0 deadlocks.
      Testes: `tests/db/counter-payments.test.ts` — repetição de corrida; `tests/db/payment-duplicates.test.ts` — D2a, D2b e D2c

## Phase 20: Telas da equipe

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos

Migration: sem migration.
Rollback: voltar o app; o banco recusa acima do disponível.

- [ ] T42 — Comandas e PDV com valor reservado
      Arquivos: `src/app/e/[establishmentId]/comandas/page.tsx`, `src/app/e/[establishmentId]/comandas/pay.tsx`, `src/app/e/[establishmentId]/pdv/sale.tsx`, `src/components/use-act.ts`, `tests/e2e/payments.spec.ts`
      Mudança: mostrar total, pago, reservado e disponível, sugerir só o disponível e mostrar o saldo por estorno em separado, fora da sugestão. Oferecer cancelar Pix, com confirmação, a dono, gerente, caixa e garçom.
      Cobre: UI-03, UI-08, UI-10, RF-25
      Acceptance criteria: o código Pix não aparece para a equipe; sem confirmação do Mercado Pago, o recebimento continua bloqueado.
      Testes: `tests/e2e/payments.spec.ts` — R$ 40,00 com R$ 30,00 reservados sugere R$ 10,00
- [ ] T43 — Entregas com pagamento em confirmação
      Arquivos: `src/app/e/[establishmentId]/entregas/deliveries.tsx`, `src/features/delivery/board.ts`, `src/features/delivery/types.ts`, `tests/e2e/delivery.spec.ts`
      Mudança: mostrar "Pagamento online em confirmação. Não cobre de novo", sem formas de recebimento. O entregador vê "Peça a um responsável para cancelar este Pix"; dono e gerente veem "Entregar com pendência". Saldo por estorno em separado, com orientação de falar com dono ou gerente antes de cobrar.
      Cobre: UI-08, UI-10, RF-29, RF-25
      Acceptance criteria: o entregador não tem opção de cancelar Pix.
      Testes: `tests/e2e/delivery.spec.ts` — visão do entregador, do garçom e do dono

## Phase 21: Agendamento global

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos
3. `.spec/features/pagamentos-duplicados-mercado-pago/openapi.yaml` — `/mercado-pago/conciliar`

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: `vercel schedules disable conciliar-pagamentos`, feito pelo responsável; telas e "conciliar agora" continuam. O merge ativa o agendamento em produção.

- [ ] T44 — Execução global com trava e rodízio
      Arquivos: `db/migrations/20261227000016_reconcile_runs.sql`, `tests/db/reconcile-schedule.test.ts`
      Mudança: criar `private.reconcile_runs`, trava com vencimento, `private.begin_run`, `private.claim_batch` e `private.end_run`. Lote limitado, rodízio por estabelecimento, começando pelas consultadas há mais tempo, inclusive de suspensos, com "não cobrado" de até 30 dias.
      Cobre: RF-20, RF-39, RF-40, RF-24, RF-37, RNF-05
      Acceptance criteria: execução sobreposta ou com `ce-id` repetido não consulta; sem pendência elegível, nenhuma chamada ao Mercado Pago.
      Testes: `tests/db/reconcile-schedule.test.ts` — trava vencida, 2 estabelecimentos, um com muitas pendências, frequências de 5 min, 15 min e 24 h
- [ ] T45 — Rota do agendador
      Arquivos: `src/app/mercado-pago/conciliar/route.ts`, `src/features/online-payment/schedule.ts`, `src/features/online-payment/charges.ts`, `src/env.ts`, `src/middleware.ts`, `.env.example`, `tests/db/reconcile-schedule.test.ts`, `tests/unit/env.test.ts`
      Mudança: criar `GET` e `POST` com Bearer em tempo constante antes de qualquer acesso ao banco; limitar cobranças e tempo; avisar a equipe dos estabelecimentos alterados. `CRON_SECRET` opcional, com 16 caracteres ou mais. Nos testes, usar `vi.stubEnv` e `vi.resetModules`.
      Cobre: RF-20, CT-01, RNF-02, RNF-06, RNF-12
      Acceptance criteria: a resposta traz só 3 contagens e `Cache-Control: no-store`; a rota não redireciona para `/entrar`.
      Testes: `tests/db/reconcile-schedule.test.ts` — 401 sem segredo ou com segredo errado, 200 sobreposta com zeros, 500 sem corpo
- [ ] T46 — Agendamento único e fim de D10
      Arquivos: `vercel.json`, `src/features/online-payment/schedule.ts`, `tests/unit/schedule.test.ts`, `README.md`, `docs/agents/architecture.md`
      Mudança: declarar 1 agendamento `*/15 * * * *` em `GET`; ler a frequência desse arquivo e informá-la em cada execução, com opção de configuração para outro agendador. Converter D10 em `it`. Documentar limites, evolução e como desligar.
      Cobre: RNF-15, RNF-16, RF-39, RNF-11, RNF-14
      Acceptance criteria: nenhum `it.fails` desta feature resta no repositório; o teste falha com 2 agendamentos.
      Testes: `tests/unit/schedule.test.ts` — até 2.976 execuções em 31 dias, frequência mínima do plano

## Phase 22: Legado e inventário

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: desligar o agendamento interrompe a adoção; nada é apagado. Não execute o inventário fora do banco local.

- [ ] T47 — Classificação do legado
      Arquivos: `db/migrations/20261227000017_legacy_charges.sql`, `tests/db/payment-legacy.test.ts`
      Mudança: gravar a data de implantação; criar `private.adopt_legacy(est)`, repetível, e `public.payment_inventory(est)`, só de leitura. `ended` sem ordem e sem estado, de até 30 dias, entra na busca e só muda com prova de crédito. Conta de origem trocada, desconectada ou desconhecida vai para resolução manual. O agendador adota em lotes. RF-22 passa a considerar legado em verificação.
      Cobre: RF-36, RF-22, RF-26, RF-24, RNF-04, RNF-05
      Acceptance criteria: executar 2 vezes dá o mesmo resultado; nenhuma linha apagada ou encerrada por idade; 1 aviso resumido por estabelecimento.
      Testes: `tests/db/payment-legacy.test.ts` — cada grupo legado, sessão com várias cobranças legadas
- [ ] T48 — Inventário só de leitura
      Arquivos: `scripts/payment-inventory.ts`, `package.json`, `src/app/e/[establishmentId]/pagamentos/page.tsx`, `tests/db/payment-legacy.test.ts`, `README.md`
      Mudança: script com transação somente leitura que mostra quantidade e valor por grupo e estabelecimento, sem nome, mesa ou WhatsApp. A tela Pagamentos mostra o próprio inventário.
      Cobre: RF-36
      Acceptance criteria: o README diz que só responsável autorizado o executa em produção.
      Testes: `tests/db/payment-legacy.test.ts` — o script não altera linhas no banco local

## Phase 23: Métricas e alertas

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: voltar o app; avisos ficam genéricos. Risco: consulta pesada na leitura frequente.

- [ ] T49 — Métricas e alertas no banco
      Arquivos: `db/migrations/20261227000018_payment_metrics.sql`, `src/features/push/input.ts`, `tests/db/payment-metrics.test.ts`
      Mudança: criar `public.payment_metrics(est)` para dono e gerente e `public.platform_payment_health()` para o admin, só com contagens, idades e situação do agendador. Prejuízo, cortesia, pendência e recuperação em campos separados. `staff_feed` ganha 1 chave por condição de RF-38. Atraso de 2 vezes a frequência mais a variação, calculado na leitura.
      Cobre: RF-37, RF-38, RF-24, RNF-05
      Acceptance criteria: nenhum valor, nome, mesa ou WhatsApp chega à plataforma; a mesma condição mantém 1 chave.
      Testes: `tests/db/payment-metrics.test.ts` — cenário com números conhecidos; agendador parado, com erro e desligado
- [ ] T50 — Métricas nas telas
      Arquivos: `src/app/e/[establishmentId]/pagamentos/page.tsx`, `src/app/e/[establishmentId]/pagamentos/metrics.tsx`, `src/app/plataforma/page.tsx`, `tests/e2e/payments.spec.ts`
      Mudança: mostrar métricas ao dono e ao gerente e a saúde do agendador na Plataforma.
      Cobre: RF-37, RF-38
      Acceptance criteria: cortesia nunca aparece somada a prejuízo.
      Testes: `tests/e2e/payments.spec.ts` — falha do agendador aparece sem execução recente

## Phase 24: Ativação por estabelecimento

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: desligar a chave. Esta fase cria a função de ligar, mas não liga nenhum estabelecimento.

- [ ] T51 — Função de ativação por estabelecimento
      Arquivos: `db/migrations/20261227000019_payment_activation.sql`, `tests/db/payment-protection.test.ts`
      Mudança: criar `public.set_payment_protection(est, ligar, inventário conferido)`, só para admin da plataforma, com auditoria. Para ligar, exigir inventário confirmado, legado adotado e execução recente do agendador com sucesso. Desligar é sempre permitido e não apaga nada.
      Cobre: RF-41, RF-24, RNF-05, RNF-13, RNF-14
      Acceptance criteria: a migration não liga a chave em nenhum estabelecimento; ligar um não muda outro.
      Testes: `tests/db/payment-protection.test.ts` — dono, gerente e outros recusados; desligar com cobranças e parcelas abertas; religar
- [ ] T52 — Chave na tela da Plataforma
      Arquivos: `src/app/plataforma/page.tsx`, `src/app/plataforma/actions.ts`, `src/features/messages.ts`, `tests/e2e/payments.spec.ts`
      Mudança: mostrar a situação e "Avaliação controlada, ainda não pronta para produção"; ligar com confirmação do inventário e desligar com confirmação.
      Cobre: RF-41, RNF-17
      Acceptance criteria: nenhum texto declara a integração pronta para produção.
      Testes: `tests/e2e/payments.spec.ts` — admin liga e desliga; condição não atendida mostra o motivo
- [ ] T53 — Documentação do comportamento novo
      Arquivos: `README.md`, `docs/agents/domain_rules.md`, `docs/agents/data_model.md`, `docs/agents/api_contracts.md`, `docs/agents/architecture.md`, `tests/unit/promises.test.ts`
      Mudança: atualizar conciliação, limites conhecidos, tabelas, rotas e ativação. Testar que telas e documentos não prometem confirmação em prazo fixo.
      Cobre: RNF-16, RNF-14
      Acceptance criteria: a documentação separa implementado, limitação e recomendação.
      Testes: `tests/unit/promises.test.ts` — ausência de promessa de prazo

## Phase 25: Relatórios

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: voltar o app esconde o bloco novo. Risco: dupla contagem.

- [ ] T54 — Relatório financeiro separado
      Arquivos: `db/migrations/20261227000020_money_report.sql`, `tests/db/money-report.test.ts`
      Mudança: acrescentar a `sales_report` um bloco com bruto, devolvido, líquido, em contestação, contestação a conferir, excedente, destinado, pendente, prejuízo, cortesia e recuperação por classificação de origem. Pagamento anulado por reversão não conta. Recuperação entra na data de `settled_at` ou, sem ela, na do registro. As chaves atuais não mudam.
      Cobre: RF-34, RF-35, RF-44, RF-24
      Acceptance criteria: nenhuma linha soma prejuízo e cortesia; o bruto de período anterior não muda por estorno; a comissão dá o mesmo resultado de hoje.
      Testes: `tests/db/money-report.test.ts` — R$ 100,00 bruto e R$ 60,00 líquido, R$ 30,00 de prejuízo e R$ 12,00 de cortesia, baixa em março e recuperação em abril
- [ ] T55 — Relatório na tela
      Arquivos: `src/features/reports/types.ts`, `src/features/reports/reports.tsx`, `tests/e2e/payments.spec.ts`
      Mudança: mostrar o bloco financeiro com rótulos distintos e "a conferir" onde o valor faltar.
      Cobre: RF-34, RF-35
      Acceptance criteria: contestação em andamento não aparece como perda.
      Testes: `tests/e2e/payments.spec.ts` — dono vê as linhas; garçom não vê

## Phase 26: Webhook

Antes de implementar, leia:
1. `.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md` — requisitos RIGID que esta fase cobre
2. `.spec/features/pagamentos-duplicados-mercado-pago/PLAN.md` — decomposição completa, dependências e riscos
3. `.spec/features/pagamentos-duplicados-mercado-pago/openapi.yaml` — `/mercado-pago/avisos`

Migration: uma nova, aditiva, compatível com o app anterior. Aplique com `pnpm db:migrate --local`, só no banco local. Nunca edite migration de fase anterior.
Rollback: voltar o app; o agendador continua. NC-08 e NC-12 estão abertas: não declare nenhuma condição de produção cumprida.

- [ ] T56 — Registro de avisos do Mercado Pago
      Arquivos: `db/migrations/20261227000021_payment_notices.sql`, `tests/db/payment-notices.test.ts`
      Mudança: criar `private.payment_notices`, sem o corpo bruto, e `private.save_notice`, que localiza pela referência, confere a conta de origem e guarda só aviso de cobrança conhecida. `claim_unresolved` e `claim_batch` incluem cobrança com aviso pendente, inclusive aprovada ou "não cobrado" há mais de 30 dias. Falha de consulta mantém o aviso pendente.
      Cobre: RF-21, RF-15, RF-20, RF-40, RF-44, RF-24, RF-37, RNF-05
      Acceptance criteria: cobrança aprovada sem aviso não entra no lote; cobrança e conta de estabelecimentos diferentes não produzem efeito.
      Testes: `tests/db/payment-notices.test.ts` — repetido, fora de ordem, conta de outro estabelecimento, falha e nova tentativa
- [ ] T57 — Rota do webhook
      Arquivos: `src/app/mercado-pago/avisos/route.ts`, `src/features/online-payment/webhook.ts`, `src/env.ts`, `src/middleware.ts`, `.env.example`, `tests/db/payment-notices.test.ts`, `tests/unit/webhook.test.ts`
      Mudança: conferir HMAC-SHA256 em tempo constante com `data.id` da query, omitindo par ausente e sem recusar por tolerância de `ts`. Gravar, responder 200 e consultar depois da resposta. Corpo limitado; situação do corpo nunca é prova.
      Cobre: RF-21, CT-02, RNF-06, RNF-07, RNF-08, RNF-12
      Acceptance criteria: assinatura inválida não consulta nem grava; a resposta não distingue cobrança desconhecida; com a API parada, responde dentro de 22 s.
      Testes: `tests/unit/webhook.test.ts` — assinatura e `ts` em segundos e milissegundos; `tests/db/payment-notices.test.ts` — 413, 500 antes de gravar, API parada, mesmo crédito por webhook, agendador e tela
- [ ] T58 — Conferência de produção documentada
      Arquivos: `README.md`, `docs/agents/api_contracts.md`, `docs/agents/architecture.md`, `docs/agents/domain_rules.md`
      Mudança: criar a seção "Portão de produção" com 3 itens (webhook com conta OAuth, estados de contestação e valor, saída dos planos gratuitos), com espaço para data, responsável e evidência, todos pendentes. Documentar o webhook e o que fazer se NC-08 não se confirmar.
      Cobre: RNF-17, RNF-11, RNF-13
      Acceptance criteria: o documento não declara nenhuma condição cumprida; 0 `it.fails` desta feature no repositório.
      Testes: busca por `it.fails` em `tests/` — nenhum resultado desta feature
