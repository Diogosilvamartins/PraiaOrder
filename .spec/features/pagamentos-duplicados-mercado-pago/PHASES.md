# Phases: pagamentos-duplicados-mercado-pago

SPEC v1.7 e PLAN.md. 26 fases e 65 tarefas. As fases 1 a 6 são histórico local. Confira P1, P2 e P4 para desenvolvimento local e a seção “Execução com o Ralph” antes de retomar.

## Phase 1: Reprodução dos defeitos em testes

Depende de: nenhuma.
Migration: sem migration.
Riscos e rollback: teste instável por corrida; reverter o commit, sem efeito no app.
Complexidade: Média — 19 defeitos isolados e barreira de concorrência.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

- [ ] T01 — Servidor de teste com falhas, busca, cancelamento e barreira
      Arquivos: `tests/fake-mercado-pago.ts`
      Mudança: acrescentar, sem mudar o comportamento padrão: perda da resposta com ordem criada e sem ordem criada, 402 no reenvio, 409, 423, 429 com `Retry-After`, atraso, `action_required` no cartão, situações da tabela de estados, busca por `external_reference` com período, busca vazia, cancelamento (`canceled_transaction` e os 409 e 404 de CT-05), estorno, contestação e barreira que segura a primeira resposta até a segunda requisição chegar.
      Cobre: RNF-09, RNF-10, RNF-12
      Acceptance criteria: nenhum arquivo fora de `tests/` muda; o servidor escuta só em `127.0.0.1`.
      Testes: `tests/db/online-payment.test.ts` e `tests/e2e/online-payment.spec.ts` continuam passando sem edição
      Dependências: none
      Risco: Baixo — só testes

- [ ] T02 — Falhas esperadas da cobrança online
      Arquivos: `tests/db/payment-duplicates.test.ts`, `tests/db/helpers.ts`
      Mudança: criar os `it.fails` H1a, H1b, H1c, H2a, H2b, D1, D3, D4, D5, D6, D8 e D9 da tabela "Falhas esperadas", cada um com teste irmão normal que prova o cenário. Criar em `helpers.ts` a função `protectPayments(est, nível)`, vazia nesta fase, e chamá-la com `online` ou `completa` na preparação dos casos que dependem da chave.
      Cobre: RNF-09, RNF-10
      Acceptance criteria: cada `it.fails` contém só a asserção final do defeito; a preparação fica fora dele e deixa o teste vermelho se quebrar; o nome cita o defeito e a fase que o converte.
      Testes: o próprio arquivo; D3 usa a barreira e repete 20 vezes
      Dependências: T01
      Risco: Médio — `it.fails` genérico esconde erro de preparação

- [ ] T03 — Falhas esperadas da equipe, da conta e do agendamento
      Arquivos: `tests/db/payment-duplicates.test.ts`, `tests/unit/schedule.test.ts`
      Mudança: criar os `it.fails` D2a, D2b, D2c, D7a, D7b, D10 e D12, com testes irmãos. D2c precisa de comanda com dois pedidos de R$ 25,00 e R$ 15,00, Pix de R$ 40,00 em aberto, o pedido de R$ 15,00 cancelado e venda nova de R$ 10,00 paga: sem o cancelamento, a venda cabe no disponível e não mostra o defeito. D10 lê `vercel.json` e espera 1 agendamento.
      Cobre: RNF-09, RNF-10
      Acceptance criteria: 19 `it.fails` no total; `pnpm test` e `pnpm test:db` verdes; nenhum arquivo fora de `tests/` muda.
      Testes: os próprios arquivos
      Dependências: T02
      Risco: Baixo

## Phase 2: Estados, conta de origem e histórico

Depende de: 1.
Migration: `20261227000001_charge_states.sql`. Colunas novas, tabela de eventos e funções redefinidas com a mesma assinatura. O app anterior continua lendo os 4 valores de `status`.
Riscos e rollback: erro na confirmação de pagamento. Voltar o app; colunas e eventos ficam e são ignorados. Se o defeito estiver na função, nova migration com a definição anterior.
Complexidade: Alta — máquina de estados e preenchimento de dados existentes.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

- [ ] T04 — Estados detalhados, conta de origem e histórico
      Arquivos: `db/migrations/20261227000001_charge_states.sql`, `tests/db/payment-states.test.ts`
      Mudança: em `online_charges`, acrescentar `state`, `mp_user_id`, `state_at`, `confirmed_state` (última situação confirmada pelo Mercado Pago) e `review_reason` (motivo da marca de resolução manual que não depende de prazo). Criar `public.charge_events`, só de inclusão, com gatilho que recusa alterar e apagar. Criar `private.move_charge(cobrança, estado, origem, motivo, ordem, código)`, que trava comanda e depois cobrança, mantém `status` com os 4 valores atuais, aceita aprovação a partir de qualquer estado, ignora aviso antigo depois da aprovação e grava 1 evento por transição. Redefinir `start_charge`, `charge_created`, `charge_paid`, `charge_failed` e `charge_ended` com a mesma assinatura e o mesmo efeito, gravando estado e evento. `charge_ended` chamada pelo app anterior deixa `state` nulo, porque o motivo não é conhecido. Preencher as linhas existentes: `creating` como em criação, `pending` como aguardando Pix ou em análise, `paid` como aprovado, `ended` sem estado. A conta de origem das antigas sai do `audit_log` (`payment_account.connected`); sem prova, fica nula.
      Cobre: RF-14, RF-19, RF-24, RNF-03, RNF-04, RNF-05
      Acceptance criteria: `creating` com mais de 60 s é lido como incerto; aprovado não regride; consulta sem mudança não gera evento.
      Testes: `tests/db/payment-states.test.ts` — cada transição válida e inválida, 1 pagamento em confirmações repetidas, simultâneas e tardias, evento sem dado sensível, evento não alterável, linhas no formato antigo
      Dependências: T03
      Risco: Alto — toca a confirmação de pagamento

- [ ] T05 — Teste de compatibilidade com o app anterior
      Arquivos: `tests/db/payment-compat.test.ts`
      Mudança: chamar as funções com as assinaturas e a sequência do app anterior (criar, registrar ordem, consultar, confirmar, encerrar, receber, entregar, vender) e fixar as respostas de hoje. Toda fase com migration mantém este arquivo verde sem editar asserções.
      Cobre: RNF-03, RNF-14
      Acceptance criteria: nenhuma coluna removida ou renomeada; respostas iguais às atuais com a chave ausente.
      Testes: o próprio arquivo
      Dependências: T04
      Risco: Baixo

## Phase 3: Envio sem prova e liberação por prova

Depende de: 2.
Migration: `20261227000001_claim_charges_with_kind.sql`. Preserva a função antiga. O migrador ordena pelo nome completo, inclusive quando o prefixo coincide com o da Fase 2.
Riscos e rollback: Pix com erro 500 deixa de ser encerrado e aparece como em uso para outras pessoas por até 10 min, pela regra atual. Voltar o app; reaparecem D4, D5 e D6.
Complexidade: Média — mapa puro e um só fluxo alterado.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

- [ ] T06 — Mapa único de situações e erros do Mercado Pago
      Arquivos: `src/features/online-payment/mercado-pago.ts`, `src/features/online-payment/order-state.ts`, `tests/unit/order-state.test.ts`
      Mudança: criar função pura que converte `status` e `status_detail` no estado da SPEC, com par desconhecido virando incerto. Fazer `createPixOrder`, `createCardOrder` e a consulta usarem o mesmo mapa. `MercadoPagoError` passa a levar `status` e `retryAfter`. Corpo ilegível em 200 ou 201 vira erro sem prova. `refunded` sem pagamento registrado encerra como estornado, como hoje. `partially_refunded` e `charged_back` em cobrança sem pagamento devolvem, até a T45, incerto com motivo de resolução manual.
      Cobre: RF-09, RF-12, RF-15, RF-16
      Acceptance criteria: cartão em `action_required` é em análise; nenhuma mensagem de erro leva token, documento, e-mail ou código Pix.
      Testes: `tests/unit/order-state.test.ts` — uma linha por par da tabela, inclusive `canceled_transaction` e par desconhecido
      Dependências: T04
      Risco: Médio — inferência sobre situações finais

- [ ] T07 — Envio sem prova vira incerto e prova libera na hora
      Arquivos: `db/migrations/20261227000001_claim_charges_with_kind.sql`, `src/features/online-payment/charges.ts`, `src/app/mesa/pay.tsx`, `tests/db/payment-states.test.ts`, `tests/db/payment-duplicates.test.ts`, `tests/db/online-payment.test.ts`
      Mudança: Obter o meio via `private.claim_charges_with_kind` e repassá-lo a `orderState`. Cobrir cartão incerto que volta a `in_review` com `waiting_payment` ou `waiting_transfer`. Trocar as chamadas diretas por `private.move_charge`. Seguir a tabela "Resposta ao envio": 402 no único envio recusa; timeout, 409, 423, 429, 5xx e demais ficam incertos, para Pix e cartão; erro antes de enviar fica não enviado. Retirar o reenvio imediato do cartão. Na conciliação, prova de recusa, cancelamento ou expiração encerra na mesma consulta, sem o prazo de `charge_failed`. Estorno parcial ou contestação grava `review_reason`, sem aprovar nem liberar. Pix incerto responde `unknown`; o texto da tela deixa de falar só de cartão. Converter D4, D5 e D6 em `it`.
      Cobre: RF-09, RF-12, RF-13, RF-14, RF-15, RF-16, RNF-06, RNF-11
      Acceptance criteria: cada resposta sem prova mantém a cobrança não resolvida; tentativa encerrada antes do envio permite nova cobrança; logs sem dado sensível.
      Testes: `tests/db/payment-states.test.ts` — uma linha por resposta ao envio, estorno parcial e contestação sem pagamento; `online-payment.test.ts:107` passa a esperar `unknown`, com nova tentativa ainda aceita porque a chave está desligada
      Dependências: T06
      Risco: Médio — sem reenvio, mais cartões ficam incertos até a T09

## Phase 4: Busca pela referência e intervalos

Depende de: 3.
Migration: `20261227000002_charge_claims.sql`. Colunas, tabela e funções novas; `claim_charges` intacta para o app anterior.
Riscos e rollback: formato da busca diferente do esperado mantém a cobrança incerta, sem liberar valor. Voltar o app; cartão sem resposta volta a não ser conciliado.
Complexidade: Alta — API externa e lote por estabelecimento.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

- [ ] T08 — Seleção de cobranças com intervalo progressivo
      Arquivos: `db/migrations/20261227000002_charge_claims.sql`, `tests/db/payment-search.test.ts`
      Mudança: acrescentar `retry_at` e `checked_ok_at`; criar `public.charge_orders` (várias ordens da mesma referência). Criar `private.claim_unresolved(estabelecimento, sessão, cobrança, sob demanda, limite)`, que devolve cobranças não resolvidas com ou sem ordem, só da conta conectada que as gerou, com intervalo igual ao maior entre 6 s, 1/50 da idade e `retry_at`. Criar `private.charge_checked` (resultado da consulta e `Retry-After`) e `private.charge_found` (ordem encontrada pela referência). Trocar o índice parcial por outro que cubra as não resolvidas, mantendo o antigo. `claim_charges` continua igual.
      Cobre: RF-10, RF-16, RF-22, RF-24, RF-39, RNF-05, RNF-08, CT-06
      Acceptance criteria: a mesma cobrança não é devolvida 2 vezes em menos de 6 s, somando chamadas simultâneas.
      Testes: `tests/db/payment-search.test.ts` — intervalo por idade, `Retry-After`, conta trocada não consultada, outro estabelecimento não devolvido
      Dependências: T07
      Risco: Médio

- [ ] T09 — Busca pela referência e conciliação por estabelecimento
      Arquivos: `src/features/online-payment/mercado-pago.ts`, `src/features/online-payment/charges.ts`, `src/features/online-payment/account.ts`, `tests/db/payment-search.test.ts`
      Mudança: criar `searchOrders` (`GET /v1/orders` com `external_reference`, `begin_date` e `end_date`, período de até 30 dias que cobre a criação). `reconcile` consulta por id ou, sem ordem, pela referência; agrupa por estabelecimento e usa a chave de cada um, conferindo a conta de origem. Aceita só referência e valor iguais. Busca vazia não muda o estado. Duas ordens sem as duas aprovadas marcam para resolução manual; duas aprovadas registram 1 pagamento e guardam a segunda em `charge_orders`. Formato inesperado da busca conta como falha de consulta.
      Cobre: RF-10, RF-11, RF-12, RF-14, RF-16, RF-20, RNF-02, CT-04
      Acceptance criteria: cartão sem resposta e cobrado entra na comanda 1 vez na primeira conciliação que acha a ordem; falha de um estabelecimento não impede o outro.
      Testes: `tests/db/payment-search.test.ts` — cartão e Pix encontrados, valor ou referência diferente, buscas vazias repetidas, 500, timeout, 429, duas ordens, dois estabelecimentos com chaves diferentes
      Dependências: T08
      Risco: Alto — formato da busca ainda não conferido em ambiente de teste (passo P3)

- [ ] T10 — Conciliação do delivery incerto e fim do defeito H1a
      Arquivos: `src/app/delivery/[code]/[orderId]/estado/route.ts`, `tests/db/payment-duplicates.test.ts`, `README.md`, `docs/agents/domain_rules.md`
      Mudança: disparar a conciliação do delivery mesmo sem cobrança visível na tela; o banco já espaça as consultas. Converter H1a em `it`. Atualizar o limite conhecido "cartão sem resposta não é conciliado".
      Cobre: RF-10, RF-16, RNF-11
      Acceptance criteria: cobrança incerta do delivery é consultada quando a tela consulta o estado.
      Testes: `tests/db/payment-duplicates.test.ts` — H1a; `tests/db/delivery.test.ts` continua verde
      Dependências: T09
      Risco: Baixo

## Phase 5: Cálculo dos valores e chave desligada

Depende de: 2 (na ordem, roda depois da 4).
Migration: `20261227000003_tab_money.sql`. Função e tabela novas, sem uso pelas funções atuais.
Riscos e rollback: cálculo errado afeta fases futuras, não o app atual. Nada a voltar no app.
Complexidade: Média — fórmula única com muitos termos.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

- [ ] T11 — Cálculo único dos valores e chave desligada
      Arquivos: `db/migrations/20261227000003_tab_money.sql`, `tests/db/tab-money.test.ts`, `tests/db/helpers.ts`
      Mudança: criar `private.tab_money(comanda)`, que devolve total, pago, devolvido, reservado, disponível, saldo por estorno, pendente, prejuízo, cortesia e excedente; os campos ainda sem origem valem 0. Reservado soma toda cobrança não resolvida, de qualquer sessão e idade. Criar `public.payment_protection` (nível `online` ou `completa` por estabelecimento; sem linha, `desligada`) e `private.protection_level(est)`, sem nenhuma função que permita subir. `protectPayments` passa a gravar o nível pedido, com o usuário administrador do banco de teste.
      Cobre: RF-01, RF-07, RF-24, RF-41, RNF-05
      Acceptance criteria: nenhuma função atual usa a chave nesta fase; `payment-compat.test.ts` fica verde.
      Testes: `tests/db/tab-money.test.ts` — cobranças de 11 min e 24 h somadas, disponível nunca negativo, estabelecimento novo desligado
      Dependências: T05
      Risco: Médio — cálculo usado por todas as fases seguintes

## Phase 6: Prazo e conciliação sob demanda

Depende de: 4 e 5.
Migration: `20261227000004_charge_deadline.sql`. Só funções novas.
Riscos e rollback: excesso de consultas; o intervalo mínimo fica no banco. Voltar o app remove a rota.
Complexidade: Média — cálculo de prazo e rota nova.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

- [ ] T12 — Prazo de resolução manual e lista de casos
      Arquivos: `db/migrations/20261227000004_charge_deadline.sql`, `tests/db/payment-deadline.test.ts`
      Mudança: criar `private.needs_decision(cobrança)`, calculada na leitura pela tabela de RF-17 ou por `review_reason` preenchido, e `public.payment_cases(est)`, só para dono e gerente, com valor, comanda, data, tentativas, estado, motivo da marca e histórico. Criar `public.claim_now(est, cobrança)`, que confere papel e ignora o intervalo progressivo, mas respeita 6 s e `Retry-After`. Gravar 1 evento quando a marca é observada pela primeira vez.
      Cobre: RF-17, RF-19, RF-24, RF-42, RNF-05
      Acceptance criteria: nenhum prazo vencido muda estado nem libera valor.
      Testes: `tests/db/payment-deadline.test.ts` — os 3 prazos, consulta não reinicia prazo, incerto que passa a em análise usa 30 min, sem chave de acesso válida, contestação sem pagamento marcada na hora
      Dependências: T10, T11
      Risco: Baixo

- [ ] T13 — Conciliar agora
      Arquivos: `src/features/online-payment/resolve.ts`, `src/features/online-payment/charges.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `tests/db/payment-deadline.test.ts`
      Mudança: criar a rota no formato dos handlers JSON da equipe (`isOwnJson`, `sessionUser`, tamanho, Zod por `kind`). O tipo `reconcile` consulta as pendências do estabelecimento ou a cobrança escolhida, dentro do app, e devolve consultadas, resolvidas e falhas.
      Cobre: RF-42, RF-24, RNF-08
      Acceptance criteria: não chama a Vercel; pedido simultâneo deixa 1 pagamento e 1 evento por transição.
      Testes: `tests/db/payment-deadline.test.ts` — papéis recusados, cobrança de outro estabelecimento, toques repetidos, disputa com a consulta da tela
      Dependências: T12
      Risco: Baixo

## Phase 7: Cancelamento de Pix e autorização da gestão

Depende de: 5 e 6.
Migration: `20261227000005_pix_cancel.sql`. Permissões mais restritas em operações existentes por decisões K1 e K2. Testar a versão anterior e tratar recusas nas telas.
Riscos e rollback: preservar a restrição no banco mesmo ao voltar o app. Uma versão antiga pode exibir ações que passam a ser negadas. Se a API não confirmar o cancelamento, manter a reserva e conciliar.
Complexidade: Alta — disputa entre pagamento e cancelamento.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

Validação humana P3 obrigatória antes da publicação. A validação externa da busca e do cancelamento de Pix é separada dos testes simulados. Não execute operações externas pelo Ralph.

- [ ] T14 — Autorização de cancelamento e estorno por papel, dia e caixa
      Arquivos: `db/migrations/20261227000005_pix_cancel.sql`, `tests/db/pix-cancel.test.ts`, testes de venda e anulação de pagamento afetados
      Mudança: mapear funções de venda, pedido, PDV, entrega, anulação de pagamento e devolução manual. Na migration nova, restringir toda autorização financeira a dono ou gerente ativo da barraca do recurso, inclusive caminhos legados. Rever `cancel_order`, `decide_cancel`, `reject_order` quando anula venda, `private.ask_cancel` (só solicita). Preservar assinaturas e ações operacionais sem efeito financeiro. Criar `public.charge_cancels`, `public.begin_pix_cancel` e `private.finish_pix_cancel` restrita ao servidor e à tentativa autorizada. Validar identidade autenticada, papel atual e recurso na transação. Auditar conforme RF-25 e RF-30, inclusive falhas. Nenhuma via de cliente cancela diretamente. Aplicar em todos os níveis. Implementar K2 no banco. Gerente cancela pedido apenas no dia local da venda. Para estorno ou anulação, exigir o dia local do pagamento e o caixa original aberto e comprovado. Fora desses limites, só dono. Cancelar Pix pendente independe do dia e caixa. Tratar operações combinadas pela interseção das permissões. Serializar com o fechamento e conferir data após travas. Criar `private.safe_text` já aqui conforme RF-45. Justificativa obrigatória inclusive para o dono. Proteger o histórico contra edição e exclusão.
      Cobre: RF-25, RF-30, RF-24, RF-41, RF-45, RNF-05, K1, K2
      Acceptance criteria: nenhuma chamada ao provedor ou alteração de saldo em recusa. Duas confirmações simultâneas da mesma operação geram uma única tentativa. Sem aprovação, a solicitação não cancela nada. Atualizar apenas expectativas de permissão que K1 revogou e manter cobertura de compatibilidade.
      Testes: `tests/db/pix-cancel.test.ts` e testes de cada função afetada. Dono e gerente local autorizam. Negar cliente original e vinculado, garçom, caixa, entregador, bar, cozinha, papel revogado e gestores de outra barraca. Conferir acesso direto ao banco, ausência de efeito financeiro e auditoria. Cobrir meia-noite local com caixa aberto, fechamento no mesmo dia, caixa substituto ou ausente, data adulterada, fechamento concorrente, dono autorizado, gerente no prazo, Pix pendente de ontem, Pix pago, estorno parcial, motivo ausente e imutabilidade. Negar cartão e Pix sem ordem nesta via.
      Dependências: T13
      Risco: Médio

- [ ] T15 — Cancelamento da ordem no Mercado Pago
      Arquivos: `src/features/online-payment/mercado-pago.ts`, `src/features/online-payment/cancel.ts`, `tests/db/pix-cancel.test.ts`
      Mudança: criar `cancelOrder` (`POST /v1/orders/{id}/cancel`, com `X-Idempotency-Key` própria) e o fluxo começar, chamar fora de transação e concluir. Cancelada, expirada ou recusada libera. `order_already_canceled` leva a uma consulta. `cannot_cancel_order`, 404, timeout, 5xx e resposta desconhecida mantêm a reserva. Consulta que mostre crédito registra o pagamento e responde `paid`.
      Cobre: RF-25, RF-14, RF-16, RNF-02, RNF-06, RNF-12, CT-05
      Acceptance criteria: nenhum valor é liberado sem confirmação; o app não cancela Pix sozinho por tempo.
      Testes: `tests/db/pix-cancel.test.ts` — cada resposta de CT-05, inclusive 409 `idempotency_key_already_used` sem liberar por suposição, Pix pago durante o cancelamento, dono e gerente simultâneos, cliente e funcionário sem permissão recusados
      Dependências: T14
      Risco: Alto — API não cita Pix de forma expressa (passo P3)

- [ ] T16 — Ação financeira exclusiva de dono e gerente
      Arquivos: `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `src/features/online-payment/resolve.ts`, rotas, ações e telas existentes de venda e estorno afetadas, `tests/db/pix-cancel.test.ts`, `tests/e2e/payments.spec.ts`, `docs/agents/domain_rules.md`
      Mudança: implementar CT-07 apenas pela ação autenticada da equipe. Não criar cancelamento de Pix para mesa ou delivery do cliente. Nas ações existentes, restringir autorização de cancelamento e estorno segundo K1. Usar a sessão real, conferir origem, papel ativo e estabelecimento no servidor e no banco, sem confiar no corpo. Ocultar os controles para outros papéis, orientar a chamar dono ou gerente e preservar solicitações sem efeito financeiro. Exigir `reason` conforme RF-45. Verificar K2 em todas as vias, inclusive chamadas diretas e confirmação em tela antiga. Documentar revisão de acessos externos. Não emitir estorno pelo app.
      Cobre: RF-25, RF-30, CT-06, CT-07, RF-24, UI-10, K1, K2
      Acceptance criteria: tentativas sem autorização não chamam o Mercado Pago. Nenhum papel pode decidir em outra barraca. Estorno externo confirmado continua conciliável.
      Testes: origem diferente recebe 403. Cobrir CT-07, chamadas diretas com papel inválido, troca de barraca ou papel após abrir a tela, rotas de cliente ausentes, solicitação sem efeito e autorização válida por cada gestor. Testar as telas com caixa e garçom sem ações financeiras de cancelamento ou estorno.
      Dependências: T15
      Risco: Alto — revisar todas as rotas antigas e as permissões de banco.

## Phase 8: Resolução manual e conta conectada

Depende de: 6 e 7.
Migration: `20261227000006_charge_resolution.sql`. Tabela e funções novas; `remove_payment_account` e `save_payment_account` mantêm assinatura, e a segunda ganha `pix_open`, exceção prevista em RNF-03.
Riscos e rollback: decisão errada; registro, 30 dias de acompanhamento e reversão na Fase 10. Voltar o app tira a ação de decidir, mas a proteção da conta continua no banco.
Complexidade: Alta — decisão humana concorrente à prova.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

- [ ] T17 — Decisão manual, registro e proteção da conta conectada
      Arquivos: `db/migrations/20261227000006_charge_resolution.sql`, `tests/db/payment-resolve.test.ts`
      Mudança: criar `public.money_actions`, só de inclusão, com os campos de RF-45, e reutilizar `private.safe_text` de T14 (10 a 500 caracteres, recusa sequência com formato de cartão, CPF ou CNPJ). Criar `public.resolve_charge(cobrança, decisão, motivo, evidência, estado visto)`: exige marca de resolução manual; `in_review` se a última situação confirmada for em análise; Pix aberto exige cancelamento com resultado gravado; "cobrado" registra 1 pagamento ligado à cobrança; "não cobrado" libera e continua consultável por 30 dias; não reabre comanda. Crédito posterior a "não cobrado" é registrado; crédito posterior a "cobrado" só confirma o pagamento existente. `remove_payment_account` e `save_payment_account` com outro `mp_user_id` respondem `pix_open` se houver cobrança não resolvida ou "não cobrado" em acompanhamento.
      Cobre: RF-18, RF-19, RF-22, RF-24, RF-40, RF-45, RNF-05, CT-06
      Acceptance criteria: valores antes e depois são lidos na mesma transação; o registro não pode ser alterado nem apagado.
      Testes: `tests/db/payment-resolve.test.ts` — papéis recusados, texto vazio, curto e com número proibido, 2 decisões simultâneas, decisão contra crédito, crédito no 29º dia, reconexão da mesma conta aceita
      Dependências: T16
      Risco: Alto — decisão humana move saldo

- [ ] T18 — Fluxo de decisão no app e fim de D7
      Arquivos: `src/features/online-payment/resolve.ts`, `src/features/online-payment/account.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `src/app/mercado-pago/retorno/route.ts`, `src/features/messages.ts`, `tests/db/payment-resolve.test.ts`, `tests/db/payment-duplicates.test.ts`
      Mudança: tipo `resolve`: confirmar autorização explícita do dono ou gerente da barraca antes de tentar cancelar Pix. Exigir o motivo também no cancelamento indireto e manter K2. Não usar resolução como atalho para cancelar. Depois consultar o Mercado Pago, tentar cancelar se for Pix aberto e só então decidir; prova nova responde `stale`. Mostrar `pix_open` ao conectar outra conta, sem prometer 30 minutos no texto. Converter D7a e D7b em `it`.
      Cobre: RF-18, RF-22, RNF-11, RNF-12, RNF-16, CT-06
      Acceptance criteria: nenhuma decisão é gravada antes do resultado da consulta ou da falha dela.
      Testes: `tests/db/payment-resolve.test.ts` — prova vence a decisão, consulta que falha não impede a decisão permitida, `in_review` mesmo com o Mercado Pago fora do ar
      Dependências: T17
      Risco: Médio

## Phase 9: Tela Pagamentos e aviso

Depende de: 8.
Migration: `20261227000007_payment_alert.sql`. `staff_feed` com a mesma assinatura e 1 chave a mais; o app anterior mostra texto genérico.
Riscos e rollback: aviso excessivo. Voltar o app; o aviso genérico continua até resolver a cobrança.
Complexidade: Média — tela nova com confirmação e valores.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

- [ ] T19 — Aviso de cobrança a resolver
      Arquivos: `db/migrations/20261227000007_payment_alert.sql`, `src/features/push/input.ts`, `tests/db/payment-deadline.test.ts`, `tests/unit/push.test.ts`
      Mudança: redefinir `public.staff_feed` com 1 chave `resolver:<cobrança>` para dono e gerente enquanto a marca existir, e incluir o caso em `rev`. Texto do push sem nome, mesa ou valor.
      Cobre: UI-05, RF-17, RF-24
      Acceptance criteria: a mesma cobrança mantém 1 chave estável.
      Testes: `tests/db/payment-deadline.test.ts` — aviso some ao resolver; caixa, garçom e entregador não recebem
      Dependências: T18
      Risco: Baixo — o app anterior mostra "Há uma novidade"

- [ ] T20 — Tela Pagamentos: conciliar e decidir
      Arquivos: `src/app/e/[establishmentId]/pagamentos/page.tsx`, `src/app/e/[establishmentId]/pagamentos/cases.tsx`, `src/app/e/[establishmentId]/pagamentos/use-money.ts`, `src/auth/permissions.ts`, `src/features/panel/nav.ts`, `tests/unit/permissions.test.ts`, `tests/e2e/payments.spec.ts`
      Mudança: criar a tela só para dono e gerente (ação `payments.resolve`), com casos, histórico, "Conciliar agora" e decisão. Mostrar valores atuais e como ficarão, pedir confirmação, justificativa e evidência, avisar para não digitar cartão nem documento e explicar por que "não cobrado" não aparece em análise. O prazo de espera do navegador cobre a chamada ao Mercado Pago.
      Cobre: UI-04, UI-05, RF-18, RF-42
      Acceptance criteria: a tela funciona em celular e não mostra código Pix, token ou documento.
      Testes: `tests/e2e/payments.spec.ts` — dono decide; garçom não vê a área e recebe 404
      Dependências: T19
      Risco: Baixo

## Phase 10: Pendência, liberação da mesa e reversão da decisão de cobrança

Depende de: 5, 8 e 9.
Migration: `20261227000008_tab_debts.sql`. Tabelas e funções novas; `tabs.status` continua `closed`; `reopen_tab` usa o código `stale`, que já existe.
Riscos e rollback: comanda liberada parecer paga, ou pagamento duplicado depois da reversão; a mesma linha é reativada. Voltar o app: comandas liberadas aparecem como fechadas comuns, e a pendência fica guardada. Até a Fase 16, a pendência só pode ser consultada ou quitada por crédito.
Complexidade: Alta — encerramento, sessões, próxima ocupação e reversão. Se a fase parar no Ralph, dividir em T21–T22 e T23–T24 só na execução, sem renumerar.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

- [ ] T21 — Pendência financeira e liberação da mesa
      Arquivos: `db/migrations/20261227000008_tab_debts.sql`, `tests/db/tab-debts.test.ts`
      Mudança: criar `public.tab_debts` e `public.tab_debt_moves`, só de inclusão nos lançamentos. Criar `public.release_tab(comanda, justificativa, evidência opcional)` para dono e gerente: exige cobrança não resolvida e disponível zero, encerra a comanda, congela a taxa, encerra as sessões, cria a pendência e deixa a mesa livre, e não "Paga". Crédito posterior reduz a pendência na mesma transação do pagamento. `reopen_tab` responde `stale` com pendência. `session_paid` e `session_receipt` não tratam comanda liberada como conta paga. `list_tabs` identifica a comanda com pendência, mesmo depois de 12 h.
      Cobre: RF-27, RF-28, RF-24, RF-45, RNF-05, UI-09
      Acceptance criteria: a liberação não altera itens, consumo nem estoque; pedido novo na mesa abre outra comanda.
      Testes: `tests/db/tab-debts.test.ts` — próxima ocupação sem dados da anterior, crédito tardio na comanda original, liberação recusada com valor disponível, registro "sem evidência"
      Dependências: T20
      Risco: Alto — muda o encerramento da comanda

- [ ] T22 — Reversão da decisão de cobrança no banco
      Arquivos: `db/migrations/20261227000008_tab_debts.sql`, `tests/db/payment-revert.test.ts`
      Mudança: na mesma migration da T21, criar `public.revert_action(ação, motivo, evidência)`, que nesta fase aceita só decisão de cobrança e responde `bad` às demais. Reverter "cobrado" anula o pagamento sem apagar e volta a reservar; crédito posterior reativa a mesma linha, porque `payments.charge_id` é único. Reverter "não cobrado" volta a reservar. A cobrança volta à conciliação com a marca de resolução manual. Comanda fechada não reabre e ganha pendência. Crédito confirmado pelo Mercado Pago não é reversível.
      Cobre: RF-33, RF-45, RF-24, RNF-05
      Acceptance criteria: o registro original permanece; depois de reversão e crédito há exatamente 1 pagamento válido.
      Testes: `tests/db/payment-revert.test.ts` — "cobrado" e "não cobrado", crédito depois da reversão, reversão dupla recusada, valor já pago de outra forma deixa o disponível em zero, comanda fechada
      Dependências: T21
      Risco: Alto — desfaz lançamento financeiro

- [ ] T23 — Ações de liberar mesa e reverter
      Arquivos: `src/features/online-payment/resolve.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `src/features/service/staff.ts`, `tests/db/tab-debts.test.ts`, `tests/db/payment-revert.test.ts`, `tests/db/floor.test.ts`
      Mudança: criar os tipos `release-tab` e `revert` e os tipos de leitura da pendência em `listTabs`.
      Cobre: RF-27, RF-33, CT-06
      Acceptance criteria: responde só `ok`, `stale`, `forbidden` ou `bad`.
      Testes: `tests/db/tab-debts.test.ts` e `tests/db/payment-revert.test.ts` — papéis recusados, justificativa vazia, liberação simultânea a crédito e a pedido novo, reversão concorrente ao crédito
      Dependências: T22
      Risco: Médio

- [ ] T24 — Telas de liberação, reversão e listas só de leitura
      Arquivos: `db/migrations/20261227000008_tab_debts.sql`, `src/app/e/[establishmentId]/comandas/page.tsx`, `src/app/e/[establishmentId]/comandas/release.tsx`, `src/app/e/[establishmentId]/pagamentos/page.tsx`, `src/app/e/[establishmentId]/pagamentos/cases.tsx`, `src/app/e/[establishmentId]/pagamentos/watch.tsx`, `tests/db/tab-debts.test.ts`, `tests/e2e/payments.spec.ts`
      Mudança: na mesma migration, criar `public.money_watch(est)`, só para dono e gerente, com pendências abertas e comandas com pago acima do total, valor e idade. Mostrar as 2 listas em Pagamentos, sem ações. Oferecer "Reverter" nos casos decididos. Em Comandas, identificar comanda com pendência e oferecer "Liberar com pendência" quando o banco permitir, com justificativa obrigatória e evidência opcional.
      Cobre: UI-04, UI-09, RF-27, RF-28, RF-33
      Acceptance criteria: as listas não têm botão de baixa nem de devolução; a tela não sugere cancelar item para dar cortesia.
      Testes: `tests/e2e/payments.spec.ts` — mesa liberada recebe nova ocupação sem dados da anterior; dono reverte; `tests/db/tab-debts.test.ts` — listas recusadas a outros papéis
      Dependências: T23
      Risco: Médio

## Phase 11: Agendamento global

Depende de: 4, 8 e 9.
Migration: `20261227000009_reconcile_runs.sql`. Tabelas e funções internas novas.
Riscos e rollback: cota do plano, trava presa ou rota pública. `vercel schedules disable conciliar-pagamentos` desliga sem deploy. Rollback do deploy restaura os agendamentos do deploy anterior: conferir a lista na Vercel depois. Telas e "conciliar agora" continuam.
Complexidade: Média — trava com vencimento e rodízio.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

Teste o agendador localmente. P8 fica para o responsável pela publicação. Não configure segredos ou agendamentos remotos.

- [ ] T25 — Execução global com trava e rodízio
      Arquivos: `db/migrations/20261227000009_reconcile_runs.sql`, `tests/db/reconcile-schedule.test.ts`
      Mudança: criar `private.reconcile_runs`, com id externo único, início, fim, resultado, contagens e frequência informada, e uma linha de trava com vencimento. Criar `private.begin_run`, `private.claim_batch` (lote limitado, rodízio por estabelecimento, começando pelas consultadas há mais tempo, inclusive suspensos) e `private.end_run`. `claim_batch` inclui "não cobrado" de até 30 dias.
      Cobre: RF-20, RF-39, RF-40, RF-24, RF-37, RNF-05
      Acceptance criteria: sem pendência elegível, nenhuma chamada ao Mercado Pago.
      Testes: `tests/db/reconcile-schedule.test.ts` — sobreposição, trava vencida, `ce-id` repetido, 2 estabelecimentos com chaves diferentes, um com muitas pendências, frequências de 5 min, 15 min e 24 h
      Dependências: T24
      Risco: Médio

- [ ] T26 — Rota do agendador
      Arquivos: `src/app/mercado-pago/conciliar/route.ts`, `src/features/online-payment/schedule.ts`, `src/features/online-payment/charges.ts`, `src/env.ts`, `src/middleware.ts`, `.env.example`, `tests/db/reconcile-schedule.test.ts`, `tests/unit/env.test.ts`
      Mudança: criar `GET` e `POST` com Bearer em comparação de tempo constante, antes de qualquer acesso ao banco. Limitar cobranças e tempo por execução, com folga para a trava, e avisar a equipe dos estabelecimentos alterados. `CRON_SECRET` opcional no ambiente, com 16 caracteres ou mais. Nos testes, usar `vi.stubEnv` e `vi.resetModules`, porque `env()` guarda o resultado.
      Cobre: RF-20, CT-01, RNF-02, RNF-06, RNF-12
      Acceptance criteria: a resposta traz só 3 contagens e `Cache-Control: no-store`.
      Testes: `tests/db/reconcile-schedule.test.ts` — 401 sem segredo ou com segredo errado, 200 sobreposta com zeros, 500 sem corpo, sem redirecionar para `/entrar`
      Dependências: T25
      Risco: Médio — rota pública

- [ ] T27 — Agendamento único e fim de D10
      Arquivos: `vercel.json`, `src/features/online-payment/schedule.ts`, `tests/unit/schedule.test.ts`, `README.md`, `docs/agents/architecture.md`
      Mudança: declarar 1 agendamento `*/15 * * * *` em `GET`. O app lê a frequência desse arquivo e a informa em cada execução; outro agendador pode informar a dele por configuração. Converter D10 em `it` e testar quantidade, frequência mínima do plano e teto mensal. Documentar limites do Hobby e do Neon Free, evolução e como desligar.
      Cobre: RNF-15, RNF-16, RF-39, RNF-11, RNF-14
      Acceptance criteria: existe 1 agendamento e ele não depende do número de estabelecimentos.
      Testes: `tests/unit/schedule.test.ts` — até 2.976 execuções em 31 dias, falha com 2 agendamentos
      Dependências: T26
      Risco: Médio — o merge ativa o agendamento em produção

## Phase 12: Parcela e reserva online

Depende de: 5, 7 e 10.
Migration: `20261227000010_payment_intents.sql`. Tabelas e colunas nulas; índices só alcançam linhas criadas em `online` ou `completa`; `start_charge` aceita a chamada antiga; o cancelamento de pedido só ganha a trava da comanda.
Riscos e rollback: deadlock ou bloqueio indevido. Com a chave desligada, só as travas mudam. Voltar o app; se a trava falhar, nova migration com a definição anterior.
Complexidade: Alta — regra central e corridas.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

- [ ] T28 — Cancelamento de pedido na ordem fixa de travas
      Arquivos: `db/migrations/20261227000010_payment_intents.sql`, `tests/db/tab-locks.test.ts`
      Mudança: redefinir `cancel_order`, `decide_cancel` e `reject_order` para travar pedido e depois comanda, preservando as restrições K1 e K2 da T14 e as respostas atuais. Conferir que `set_tab_service`, `ask_cancel` e o gatilho da entrega seguem a mesma ordem.
      Cobre: RNF-01, RF-30, RNF-03
      Acceptance criteria: total, pago e reservado terminam coerentes em qualquer ordem dos eventos.
      Testes: `tests/db/tab-locks.test.ts` — 100 repetições de cancelamento contra cobrança online e contra recebimento, com 0 deadlocks; manter os testes de autorização de K1 verdes, inclusive nas funções redefinidas
      Dependências: T27
      Risco: Médio — altera função usada pela cozinha e pelo salão

- [ ] T29 — Parcela persistente e reserva online
      Arquivos: `db/migrations/20261227000010_payment_intents.sql`, `tests/db/payment-intents.test.ts`
      Mudança: na mesma migration, criar `public.payment_intents` e `public.payment_intent_sessions`; acrescentar `intent_id`, `request_key` e a marca do nível de criação em `online_charges`. Índices únicos parciais garantem 1 cobrança não resolvida por parcela e 1 parcela não resolvida por sessão e comanda, só para as criadas em `online` ou `completa`. `start_charge` ganha `key` opcional, com valor padrão, e lê o nível depois de travar a comanda. Em `online` e `completa`: aceita só o que cabe no disponível, responde `changed` ou `waiting` antes de gravar, devolve o mesmo Pix, bloqueia sessões da parcela com cobrança não resolvida, trata Pix aberto de outro valor ou meio como `waiting` e considera cobranças sem parcela da mesma sessão. Em `desligada`, grava a parcela e segue as regras atuais. `split_locked` trava enquanto houver cobrança não resolvida, nos 2 níveis ligados. `customer_tab`, `delivery_track` e `customer_feed` ganham campos novos com a tentativa, o disponível e o aviso de outro pagamento, sem mudar os atuais.
      Cobre: RF-01, RF-02, RF-03, RF-04, RF-05, RF-07, RF-08, RF-23, RF-26, RF-41, RF-24, RNF-01, RNF-05, CT-06
      Acceptance criteria: com a chave desligada, `payment-compat.test.ts` fica verde; a parcela sobrevive ao fim da sessão.
      Testes: `tests/db/payment-intents.test.ts` — cartão nos 3 estados com e sem marca contra 4 pedidos novos, repetição da mesma `key`, `key` em outra sessão, trocar meio mantém a parcela, trocar valor cria outra, identificador de outra comanda recusado, subir o nível com cobranças em aberto
      Dependências: T28
      Risco: Alto — regra central do bloqueio

- [ ] T30 — Chave do pedido e resultado repetível no app
      Arquivos: `src/features/online-payment/charges.ts`, `src/features/customer/session.ts`, `src/features/delivery/types.ts`, `src/features/delivery/delivery.ts`, `tests/db/payment-intents.test.ts`
      Mudança: aceitar `key` nos 2 tipos e devolver o resultado da cobrança original pelo estado dela. Tipar os campos novos do banco.
      Cobre: RF-08, RNF-02, RNF-12, CT-03
      Acceptance criteria: pedido sem `key` continua aceito.
      Testes: `tests/db/payment-intents.test.ts` — cartão parcial aprovado cuja resposta se perdeu; `key` com valor diferente responde `invalid`; servidor parado por 5 s não impede outra sessão de travar a comanda
      Dependências: T29
      Risco: Médio

- [ ] T31 — Corridas e conversão de H1b, H1c, H2, D1, D3, D8 e D9
      Arquivos: `tests/db/payment-intents.test.ts`, `tests/db/payment-duplicates.test.ts`, `tests/db/online-payment.test.ts`
      Mudança: cobrir 10 pedidos simultâneos só Pix, só cartão e misturados, na mesma sessão e em sessões independentes. Converter os 8 `it.fails` em `it`, sem mudar as asserções, com `protectPayments(est, 'online')`. Duplicar no nível `online` os testes atuais que a SPEC lista como conflitantes.
      Cobre: RF-02, RF-03, RF-05, RF-23, RNF-01, RNF-11, RNF-12
      Acceptance criteria: nenhuma cobrança online nova é aceita acima do disponível.
      Testes: `tests/db/payment-intents.test.ts` e `tests/db/payment-duplicates.test.ts` — corrida repetida 20 vezes; 100 repetições contra recebimento presencial sem deadlock
      Dependências: T30
      Risco: Médio — teste instável

## Phase 13: Telas do cliente e aviso à equipe

Depende de: 7 e 12.
Migration: `20261227000011_staff_notice.sql`. Só campos novos em 3 leituras; nenhuma gravação muda.
Riscos e rollback: cliente sem saída na tela, ou equipe ignorar o aviso. Voltar o app; o banco continua com as regras do nível, e a tela antiga mostra mensagem genérica.
Complexidade: Alta — muitos estados em 2 fluxos do cliente e 3 telas da equipe.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

- [ ] T32 — Telas do cliente sem segunda cobrança
      Arquivos: `src/app/mesa/pay.tsx`, `src/app/mesa/bill.tsx`, `src/app/mesa/page.tsx`, `src/app/delivery/[code]/[orderId]/tracking.tsx`, `tests/e2e/uncertain-payment.spec.ts`, `tests/e2e/online-payment.spec.ts`
      Mudança: enviar `key` por tentativa e trocá-la após recusa definitiva. Mostrar incerto, em análise e resolução manual sem opção de pagar online. Voltar do cartão em análise não reabre opções; voltar do Pix não cancela e orienta a chamar dono ou gerente. Mostrar disponível como limite e sugestão, e aviso de outro pagamento sem dizer quem, com orientação de chamar a equipe se for da própria pessoa. Motivos diferentes para recusado e expirado. Com a chave desligada, manter o caminho atual, sem cancelamento pelo cliente.
      Cobre: UI-01, UI-02, UI-06, UI-07, UI-10, RF-04, RF-08, RF-25, RNF-16
      Acceptance criteria: nenhum texto promete prazo de confirmação nem cita o código entre aparelhos antes da T51.
      Testes: `tests/e2e/uncertain-payment.spec.ts` — recarregar mantém o aviso, nenhum botão Pix ou Cartão, cancelamento não confirmado, R$ 20,01 recusado com R$ 20,00 disponíveis
      Dependências: T31
      Risco: Médio

- [ ] T33 — Leitura do reservado para a equipe
      Arquivos: `db/migrations/20261227000011_staff_notice.sql`, `src/features/service/staff.ts`, `src/features/pdv/types.ts`, `src/features/delivery/board.ts`, `src/features/delivery/types.ts`, `tests/db/staff-notice.test.ts`
      Mudança: `list_tabs`, `pdv_view` e `delivery_board` ganham reservado, disponível e, apenas para dono ou gerente, o id e o valor do Pix cancelável, sem o código. Só leitura; nenhum recebimento muda.
      Cobre: UI-03, UI-08, RF-24, RNF-03, RNF-05
      Acceptance criteria: `payment-compat.test.ts` fica verde e nenhuma função de gravação é redefinida.
      Testes: `tests/db/staff-notice.test.ts` — valores por papel, caixa, garçom e entregador sem id do Pix, outro estabelecimento recusado, campos atuais iguais
      Dependências: T32
      Risco: Baixo

- [ ] T34 — Aviso e cancelamento de Pix nas telas da equipe
      Arquivos: `src/app/e/[establishmentId]/comandas/page.tsx`, `src/app/e/[establishmentId]/comandas/pay.tsx`, `src/app/e/[establishmentId]/pdv/sale.tsx`, `src/app/e/[establishmentId]/entregas/deliveries.tsx`, `src/components/use-act.ts`, `tests/e2e/payments.spec.ts`, `tests/e2e/delivery.spec.ts`
      Mudança: antes de confirmar recebimento, mostrar "Pagamento online em verificação", reservado, disponível e o alerta de que receber o valor reservado pode cobrar o cliente 2 vezes. Não mudar a sugestão nem recusar. Oferecer "Cancelar Pix", com justificativa obrigatória e confirmação, somente a dono e gerente da barraca. Caixa e garçom devem chamar a gestão. O entregador vê "Pagamento online em verificação. Não cobre de novo: fale com um responsável" e "Peça a um responsável para cancelar este Pix".
      Cobre: UI-03, UI-08, UI-10, RF-25
      Acceptance criteria: o aviso aparece em qualquer nível quando há valor reservado; o código Pix não aparece para a equipe.
      Testes: `tests/e2e/payments.spec.ts` — caixa vê o aviso e ainda recebe em online, caixa e garçom não podem cancelar; cancelamento não confirmado mantém o aviso; `tests/e2e/delivery.spec.ts` — entregador sem opção de cancelar
      Dependências: T33
      Risco: Médio — é a única barreira contra D2 no nível `online`

## Phase 14: Legado e inventário

Depende de: 11 e 12.
Migration: `20261227000012_legacy_charges.sql`. Marca de implantação e funções novas; nada é encerrado ou apagado.
Riscos e rollback: muitas cobranças antigas entrarem em consulta; lote e intervalo limitam. Desligar o agendamento interrompe a adoção.
Complexidade: Alta — dados antigos sem estado conhecido.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

- [ ] T35 — Classificação do legado
      Arquivos: `db/migrations/20261227000012_legacy_charges.sql`, `tests/db/payment-legacy.test.ts`
      Mudança: gravar a data de implantação. Criar `private.adopt_legacy(est)`, repetível, que dá parcela própria a cada cobrança não resolvida sem parcela. `ended` sem ordem e sem estado, de até 30 dias, entra na busca e só muda com prova de crédito. Conta de origem trocada, desconectada ou desconhecida vai para resolução manual. Comanda paga acima do total entra só no inventário até a T42. Criar `public.payment_inventory(est)`, só de leitura, para dono e gerente. O agendador chama a adoção em lotes. RF-22 passa a considerar legado em verificação.
      Cobre: RF-36, RF-22, RF-26, RF-24, RNF-04, RNF-05
      Acceptance criteria: o legado gera 1 aviso resumido por estabelecimento.
      Testes: `tests/db/payment-legacy.test.ts` — cada grupo, sessão com várias legadas, execução dupla, nenhuma linha apagada ou encerrada por idade
      Dependências: T34
      Risco: Alto — dados reais antigos

- [ ] T36 — Inventário só de leitura
      Arquivos: `scripts/payment-inventory.ts`, `package.json`, `src/app/e/[establishmentId]/pagamentos/page.tsx`, `tests/db/payment-legacy.test.ts`, `README.md`
      Mudança: script que abre transação somente leitura e mostra quantidade e valor por grupo e estabelecimento, sem nome, mesa ou WhatsApp. A tela Pagamentos mostra o próprio inventário.
      Cobre: RF-36
      Acceptance criteria: o README diz que só responsável autorizado o executa em produção.
      Testes: `tests/db/payment-legacy.test.ts` — script contra o banco local não altera linhas
      Dependências: T35
      Risco: Médio

## Phase 15: Ativação do nível `online` (proteção mínima)

Depende de: 4 e 6 a 14.
Migration: `20261227000013_payment_activation.sql`. Funções novas; nenhum nível muda.
Riscos e rollback: ligar antes da hora, ou tratar `online` como proteção total. O banco confere as condições e a tela mostra o limite. Descer para `desligada` e, se preciso, voltar o app.
Complexidade: Média — pouca lógica, efeito grande.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

Antes de qualquer rollback, siga a regra de níveis de “Execution Phases” em PLAN.md.

- [ ] T37 — Função de nível, com `online` liberado
      Arquivos: `db/migrations/20261227000013_payment_activation.sql`, `tests/db/payment-protection.test.ts`
      Mudança: criar `public.payment_level_status(est)`, só para admin da plataforma, com nível atual, próximo nível, última execução do agendador e condições que faltam. Criar `public.set_payment_level(est, nível, confirmações)`, só para admin da plataforma: sobe um nível por vez, desce sempre. Para `online`, o banco confere execução do agendador concluída dentro de 45 min e nenhuma cobrança não resolvida sem parcela. O que ele não confere (versão publicada, inventário revisto) exige confirmação expressa. Grava na auditoria nível anterior, novo e confirmações. `completa` é recusada até a T57.
      Cobre: RF-41, RF-38, RF-24, RNF-05, RNF-13, RNF-14
      Acceptance criteria: a migration não muda o nível de nenhum estabelecimento.
      Testes: `tests/db/payment-protection.test.ts` — dono, gerente e outros recusados, cada condição ausente citada pelo nome, `completa` recusada, um estabelecimento não muda outro, descer com cobranças e parcelas abertas, subir de novo, mudança de nível durante uma cobrança
      Dependências: T36
      Risco: Alto — porta de entrada do bloqueio

- [ ] T38 — Nível na tela da Plataforma
      Arquivos: `src/app/plataforma/page.tsx`, `src/app/plataforma/actions.ts`, `src/features/messages.ts`, `tests/e2e/payments.spec.ts`
      Mudança: mostrar o nível, a última execução do agendador, as condições que faltam e "Avaliação controlada, ainda não pronta para produção". No nível `online`, avisar que a equipe ainda pode receber valor reservado. Subir pede as confirmações; descer pede confirmação simples.
      Cobre: RF-41, RNF-17
      Acceptance criteria: nenhum texto declara a integração pronta para produção.
      Testes: `tests/e2e/payments.spec.ts` — admin sobe e desce; condição não atendida mostra o motivo
      Dependências: T37
      Risco: Baixo

- [ ] T39 — Documentação da proteção mínima
      Arquivos: `README.md`, `docs/agents/domain_rules.md`, `docs/agents/data_model.md`, `docs/agents/api_contracts.md`, `docs/agents/architecture.md`, `tests/unit/promises.test.ts`
      Mudança: atualizar conciliação, tabelas, rotas, níveis, limites do nível `online` e rollback por nível. Testar que telas e documentos não prometem confirmação em prazo fixo.
      Cobre: RNF-16, RNF-14
      Acceptance criteria: a documentação separa implementado, limitação e recomendação, e diz que D2 continua no nível `online`.
      Testes: `tests/unit/promises.test.ts` — textos de tela e documentação
      Dependências: T38
      Risco: Baixo — `/ai-context` sobrescreve `docs/agents/`

## Phase 16: Baixa classificada e recuperação

Depende de: 10.
Migration: `20261227000014_debt_outcomes.sql`. Coluna nula em `payments` e funções novas.
Riscos e rollback: classificação trocada; corrige-se por reversão a partir da Fase 19, e a tela só aparece na 20. Voltar o app mantém baixas registradas, sem ação.
Complexidade: Alta — valores, datas e concorrência.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

Antes de qualquer rollback, siga a regra de níveis de “Execution Phases” em PLAN.md.

- [ ] T40 — Baixa classificada e recuperação no banco
      Arquivos: `db/migrations/20261227000014_debt_outcomes.sql`, `tests/db/debt-outcomes.test.ts`
      Mudança: criar `public.write_off_debt(pendência, classificação, motivo, evidência)`, com `prejuizo` ou `cortesia` obrigatória e imutável, e `public.receive_debt(pendência, meio, valor, chave, motivo, evidência)`. Recuperação presencial só para dono e gerente, até o valor em aberto ou baixado como prejuízo; cortesia recusa. Crédito tardio reduz a classificação original e é marcado como recuperação. Acrescentar `payments.settled_at` para a data de aprovação informada pelo Mercado Pago. Preencher prejuízo e cortesia em `tab_money`.
      Cobre: RF-43, RF-44, RF-45, RF-24, RNF-05
      Acceptance criteria: a baixa não cria pagamento, não altera a comanda e não soma cortesia a prejuízo em nenhum campo.
      Testes: `tests/db/debt-outcomes.test.ts` — sem classificação recusa, 2 baixas simultâneas deixam 1, recuperação parcial de R$ 15,00 em R$ 40,00, 2 recuperações simultâneas, crédito tardio em prejuízo e em cortesia, estoque, consumo, custo e comissão iguais antes e depois
      Dependências: T39
      Risco: Alto — dinheiro e classificação contábil

- [ ] T41 — Ações de baixa e recuperação
      Arquivos: `src/features/online-payment/resolve.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `tests/db/debt-outcomes.test.ts`, `tests/db/online-payment.test.ts`
      Mudança: criar os tipos `write-off` e `receive-debt`, com classificação sem valor padrão no Zod.
      Cobre: RF-43, RF-44, RNF-12, CT-06
      Acceptance criteria: classificação ausente ou diferente responde `bad`.
      Testes: `tests/db/debt-outcomes.test.ts` — baixa concorrente ao crédito; crédito tardio informado por 2 disparos ao mesmo tempo gera 1 recuperação
      Dependências: T40
      Risco: Médio

## Phase 17: Excedente e destinação autorizada

Depende de: 10, 12, 14 e 16.
Migration: `20261227000015_tab_excess.sql`. Tabelas novas; `tab_totals` com a mesma forma e o mesmo resultado enquanto não houver devolução registrada.
Riscos e rollback: total errado ou excedente duplicado na conversão. Voltar o app; se `tab_totals` falhar, nova migration com a definição anterior.
Complexidade: Alta — função usada por todas as telas de conta.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

Antes de qualquer rollback, siga a regra de níveis de “Execution Phases” em PLAN.md.

- [ ] T42 — Excedente e destinação autorizada
      Arquivos: `db/migrations/20261227000015_tab_excess.sql`, `tests/db/tab-excess.test.ts`, `tests/db/payment-legacy.test.ts`
      Mudança: criar `public.tab_excess`, `public.tab_excess_moves` e `public.payment_returns` (devolução registrada à mão). Criar `private.sync_excess(comanda)`, chamada depois de pagamento, pedido, cancelamento, taxa e devolução, com no máximo 1 excedente aberto por comanda, e um excedente próprio para cada segunda ordem aprovada. Criar `public.resolve_excess`, que aceita devolvido ou destinado com autorização, com os campos de RF-32. Em devolução manual, conferir K2 pelo pagamento original e caixa sob trava, sem confiar na data informada. Se o vínculo for ambíguo, só o dono pode registrar. Não filtrar devoluções externas confirmadas. `private.tab_totals` mantém a forma e passa a descontar o devolvido do pago. `adopt_legacy` passa a converter cada comanda já paga acima do total em 1 excedente: origem "legado" se anterior à implantação. `money_watch` deixa de listar o que virou excedente.
      Cobre: RF-30, RF-31, RF-32, RF-36, RF-45, RF-24, UI-04, RNF-01, RNF-05
      Acceptance criteria: nenhuma opção retém valor sem autorização; excedente não entra em gorjeta, taxa ou comissão.
      Testes: `tests/db/tab-excess.test.ts` — R$ 40,00 em dinheiro e cartão tardio, cancelamento de R$ 15,00 com cartão em análise, devolução parcial, limites de K2 inclusive após fechamento e em data retroativa, destinação sem autorização recusada, consumo novo reduz o excedente; `tests/db/payment-legacy.test.ts` — conversão executada 2 vezes gera 1 excedente
      Dependências: T41
      Risco: Alto — altera a função central de totais

- [ ] T43 — Ação de excedente e aviso antes de cancelar
      Arquivos: `src/features/online-payment/resolve.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `src/app/e/[establishmentId]/pedidos/detail.tsx`, `src/features/orders/board.ts`, `tests/db/tab-excess.test.ts`
      Mudança: criar o tipo `resolve-excess` exclusivo de dono e gerente local, com checagem no banco e no servidor e registro auditável. Aplicar K2 à devolução e indicar quando só o dono pode decidir. Antes de confirmar cancelamento de pedido em comanda com cobrança não resolvida ou paga, avisar que pode haver valor a devolver.
      Cobre: RF-30, RF-32, CT-06
      Acceptance criteria: nenhuma destinação vem sugerida.
      Testes: `tests/db/tab-excess.test.ts` — papéis e campos recusados; 0 deadlocks em 100 repetições de cancelamento contra pagamento
      Dependências: T42
      Risco: Médio

## Phase 18: Estorno, contestação e saldo por estorno

Depende de: 10 e 17.
Migration: `20261227000016_payment_returns.sql`. Colunas com padrão zero, tabela nova e funções redefinidas com campos a mais.
Riscos e rollback: cobrar de novo quem recebeu estorno por cortesia, ou registrar receita de contestação alheia. Saldo em separado e correspondência segura evitam. Voltar o app: o saldo volta a aparecer somado em "Falta".
Complexidade: Alta — saldo que depende da ordem dos eventos, com NC-12 aberta.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

Antes de qualquer rollback, siga a regra de níveis de “Execution Phases” em PLAN.md.

- [ ] T44 — Estorno, contestação e saldo por estorno
      Arquivos: `db/migrations/20261227000016_payment_returns.sql`, `tests/db/payment-returns.test.ts`
      Mudança: ampliar `payment_returns` com origem Mercado Pago e criar `public.charge_disputes`, atualizada na mesma linha quando a contestação termina. Criar `private.charge_returned` e `private.charge_disputed`, idempotentes. `charge_disputed` sem pagamento registrado só aceita correspondência segura (estabelecimento, conta recebedora, valor original, número da ordem se gravado e referência): grava 1 pagamento e 1 contestação na mesma transação; senão, grava `review_reason` e não cria pagamento. Acrescentar `tabs.refund_due_cents`: aumenta só com a parte da devolução que virou dívida; cancelamento de pedido abate primeiro esse saldo; recebimento cobre primeiro o consumo não pago. `tab_people` desconta a devolução de quem pagou. Comanda encerrada não reabre e gera pendência só do que passar do excedente. `release_tab` passa a aceitar saldo por estorno sem cobrança não resolvida. `list_tabs` devolve o saldo em separado. Estorno parcial sem valor confirmado não muda saldo. Devolução registrada à mão como feita no Mercado Pago é absorvida pelo estorno confirmado.
      Cobre: RF-15, RF-27, RF-31, RF-32, RF-35, RF-24, RNF-05
      Acceptance criteria: estorno nunca apaga pagamento, reabre comanda nem cria cobrança; contestação sem correspondência segura não cria receita.
      Testes: `tests/db/payment-returns.test.ts` — todos os exemplos numéricos de RF-15 e RF-27, contestação com cada dado divergente ou ausente, avisos repetidos, consumo cancelado nas 2 ordens, estorno concorrente a recebimento, itens e estoque iguais
      Dependências: T43
      Risco: Alto — saldo com histórico; valor do estorno parcial depende de NC-12

- [ ] T45 — Estorno e contestação na conciliação e fim de D12
      Arquivos: `src/features/online-payment/charges.ts`, `src/features/online-payment/order-state.ts`, `src/features/online-payment/mercado-pago.ts`, `tests/db/payment-returns.test.ts`, `tests/db/payment-duplicates.test.ts`, `tests/unit/order-state.test.ts`
      Mudança: ligar `refunded`, `partially_refunded` e `charged_back` às funções da T44, com a chave da conta que gerou a cobrança. Ordem já estornada sem pagamento encerra como estornada, sem criar pagamento. Estorno parcial de cobrança sem pagamento registra o valor original. Isolar a leitura do valor devolvido e da conta recebedora em funções que devolvem nulo até P13 confirmar os campos. Falha de consulta mantém o caso pendente, sem virar falta de correspondência. `settled` e `reimbursed` ficam como "concluída, resultado a conferir". Cobranças marcadas nas Fases 3 a 17 são reavaliadas na próxima consulta. Converter D12 em `it`.
      Cobre: RF-15, RF-35, RNF-11
      Acceptance criteria: valor ou conta ausente gera caso "a conferir" e não muda saldo.
      Testes: `tests/db/payment-returns.test.ts` — cobrança pendente que aparece parcialmente estornada; cobrança de R$ 40,00 com ordem contestada de R$ 45,00; mesma contestação por 3 consultas simultâneas; conta recebedora ausente vai para resolução manual
      Dependências: T44
      Risco: Médio — NC-12 aberta

## Phase 19: Demais reversões

Depende de: 10, 16, 17 e 18.
Migration: `20261227000017_action_revert.sql`. Função redefinida com a mesma assinatura e mais tipos.
Riscos e rollback: reabrir valor já recuperado; testes por tipo. Voltar o app remove só a ação nova.
Complexidade: Média — 3 efeitos a desfazer sobre base já testada na Fase 10.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

Antes de qualquer rollback, siga a regra de níveis de “Execution Phases” em PLAN.md.

- [ ] T46 — Reversão de baixa e de excedente no banco
      Arquivos: `db/migrations/20261227000017_action_revert.sql`, `tests/db/payment-revert.test.ts`
      Mudança: ampliar `public.revert_action` para baixa, recuperação presencial e desfecho de excedente. Reverter baixa reabre o valor não recuperado; reverter desfecho reabre o excedente. Conferir o saldo por estorno na reversão de decisão de cobrança.
      Cobre: RF-33, RF-43, RF-44, RF-45, RF-24, RNF-05
      Acceptance criteria: o registro original permanece e só o efeito daquela decisão é desfeito.
      Testes: `tests/db/payment-revert.test.ts` — cada tipo, reversão dupla recusada, correção de classificação com 3 ações no histórico, casos da T22 sem mudança
      Dependências: T45
      Risco: Médio — desfaz lançamento financeiro

- [ ] T47 — Ação de reverter para todos os tipos
      Arquivos: `src/features/online-payment/resolve.ts`, `tests/db/payment-revert.test.ts`
      Mudança: aceitar no tipo `revert` os registros novos e devolver os valores que mudaram para a tela.
      Cobre: RF-33, CT-06
      Acceptance criteria: exatamente 1 pagamento válido depois de reversão e crédito.
      Testes: `tests/db/payment-revert.test.ts` — papéis recusados; reversão de baixa concorrente ao crédito tardio
      Dependências: T46
      Risco: Baixo

## Phase 20: Tela de pendências e excedentes

Depende de: 16, 17, 18 e 19.
Migration: sem migration.
Riscos e rollback: ação errada por engano; confirmação com valores. Voltar o app; dados preservados.
Complexidade: Média — muitas ações, sem regra nova.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

Antes de qualquer rollback, siga a regra de níveis de “Execution Phases” em PLAN.md.

- [ ] T48 — Tela de pendências e excedentes
      Arquivos: `src/app/e/[establishmentId]/pagamentos/page.tsx`, `src/app/e/[establishmentId]/pagamentos/debts.tsx`, `src/app/e/[establishmentId]/pagamentos/excess.tsx`, `src/app/e/[establishmentId]/pagamentos/watch.tsx`, `tests/e2e/payments.spec.ts`
      Mudança: trocar as listas só de leitura da T24 por pendências, baixadas e excedentes com valor, idade, histórico e ações. A baixa pede a classificação na mesma tela, sem opção marcada, e explica a diferença. Recuperação aparece só no prejuízo. Destinação avisa que nome e WhatsApp não são autorização. Excedente ligado a pagamento em contestação mostra essa situação antes da devolução. Remover `watch.tsx`.
      Cobre: UI-04, UI-09, RF-32, RF-33, RF-35, RF-43, RF-44
      Acceptance criteria: cada ação mostra valores antes e depois e pede confirmação.
      Testes: `tests/e2e/payments.spec.ts` — baixa como prejuízo e como cortesia, devolução, reversão
      Dependências: T47
      Risco: Médio

## Phase 21: Código entre aparelhos

Depende de: 12 e 13.
Migration: `20261227000018_intent_links.sql`. Tabelas e funções novas.
Riscos e rollback: quem conhece só o identificador pode esgotar as 5 tentativas; o aparelho original gera outro. Voltar o app; a parcela continua com a sessão original.
Complexidade: Alta — 3 limites atômicos.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

Antes de qualquer rollback, siga a regra de níveis de “Execution Phases” em PLAN.md.

- [ ] T49 — Código de vínculo com limites atômicos
      Arquivos: `db/migrations/20261227000018_intent_links.sql`, `tests/db/payment-link.test.ts`
      Mudança: criar `private.intent_codes` (identificador público, hash da parte secreta, validade, erros, uso) e `private.intent_code_tries`. Criar `private.new_intent_code` (só a sessão que criou a parcela; invalida o anterior) e `private.use_intent_code`. A função conta a tentativa, valida e vincula na mesma transação e devolve o resultado sem lançar exceção; falha inesperada no vínculo é contida em bloco interno, para a contagem ficar gravada. Travar na ordem comanda, sessão, parcela e código. Limites: 5 erros por código, fixo; 10 tentativas por sessão e 15 erros por parcela em 10 min, em uma só função de parâmetros. Somente as leituras do cliente passam a aceitar a sessão vinculada. O vínculo não permite cancelar ou estornar. A leitura fica restrita à parcela da sessão. Vale em `online` e `completa`.
      Cobre: RF-46, RF-05, RF-25, RF-24, RNF-05, RNF-12
      Acceptance criteria: código errado, vencido, usado, invalidado e de outra comanda têm a mesma resposta; o banco guarda só o hash.
      Testes: `tests/db/payment-link.test.ts` — 2 apresentações simultâneas em 100 repetições, 10 erros simultâneos contam 5, acerto contra a 5ª falha, 11 tentativas da mesma sessão, 15 erros da parcela somando códigos, 2 gerações simultâneas, prazo pelo relógio do banco, contagem mantida após recusa, 10 pedidos simultâneos de 2 sessões vinculadas
      Dependências: T48
      Risco: Alto — acesso a dado de pagamento por outro aparelho

- [ ] T50 — Rota do código de vínculo
      Arquivos: `src/app/mesa/pagar/vinculo/route.ts`, `src/features/online-payment/link.ts`, `src/middleware.ts`, `tests/db/payment-link.test.ts`
      Mudança: gerar identificador e 128 bits com `randomBytes`, enviar ao banco só o hash e responder `ok`, `invalid`, `session` ou `too_many`. A resposta não diz quantas tentativas restam. Tornar o caminho público no middleware.
      Cobre: RF-46, CT-08, RNF-06
      Acceptance criteria: `too_many` para quem apresenta só vem do limite da sessão; no limite da parcela, quem apresenta recebe `invalid`, e quem gera, `too_many`.
      Testes: `tests/db/payment-link.test.ts` — origem, sessão, corpo inválido e log sem código
      Dependências: T49
      Risco: Médio

- [ ] T51 — Continuar em outro aparelho
      Arquivos: `src/app/mesa/link-device.tsx`, `src/app/mesa/pay.tsx`, `src/app/mesa/bill.tsx`, `tests/e2e/uncertain-payment.spec.ts`
      Mudança: mostrar o código com validade e opção de gerar outro, avisando que o anterior deixa de valer. Aceitar o código digitado no segundo aparelho. Informar código invalidado por erros e limite da parcela. O aviso de outro pagamento da T32 passa a oferecer o código.
      Cobre: UI-11, UI-07, RF-46
      Acceptance criteria: o código não aparece em endereço enviado ao servidor.
      Testes: `tests/e2e/uncertain-payment.spec.ts` — segundo aparelho vincula, vê só a parcela e não cobra de novo
      Dependências: T50
      Risco: Baixo

## Phase 22: Recebimento presencial e entrega

Depende de: 10, 12, 13 e 18.
Migration: `20261227000019_counter_payments.sql`. Funções com a mesma assinatura; códigos novos só em `completa`.
Riscos e rollback: equipe impedida de receber; exceção e resolução já existem, e nenhum estabelecimento pode estar em `completa` antes da Fase 24. Descer para `online` restaura as regras. Reaparece D2.
Complexidade: Alta — 3 vias de recebimento e 100 repetições de corrida.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

Antes de qualquer rollback, siga a regra de níveis de “Execution Phases” em PLAN.md.

- [ ] T52 — Recebimento presencial até o disponível e exceção da entrega
      Arquivos: `db/migrations/20261227000019_counter_payments.sql`, `tests/db/counter-payments.test.ts`
      Mudança: só no nível `completa`, `add_payment` responde `bad` acima do disponível; `pdv_sale` recusa a venda inteira com erro `reserved`; `delivery_step('done')` responde `pending_online` com cobrança não resolvida. O nível é lido depois de travar a comanda. Criar `public.deliver_with_debt(pedido, justificativa, evidência opcional)`, só para dono e gerente, que conclui a entrega com pendência por cobrança não resolvida ou saldo por estorno. `delivery_board` e `pdv_view` ganham o saldo por estorno e o nível. Em `desligada` e `online`, regras atuais.
      Cobre: RF-06, RF-07, RF-29, RF-41, RF-45, RF-24, RNF-05, CT-06
      Acceptance criteria: a exceção da entrega nasce na mesma migration que o bloqueio, que nenhum estabelecimento pode ligar antes da T57.
      Testes: `tests/db/counter-payments.test.ts` — R$ 10,00 aceito e R$ 10,01 recusado para os 4 papéis em `completa`, aceito em `online`, venda recusada sem pedido gravado, entrega autorizada com registro
      Dependências: T51
      Risco: Alto — caixa, PDV e entrega

- [ ] T53 — Resultados no app, corridas e conversão de D2
      Arquivos: `src/features/service/staff.ts`, `src/features/pdv/types.ts`, `src/features/online-payment/resolve.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `tests/db/counter-payments.test.ts`, `tests/db/payment-duplicates.test.ts`, `tests/db/online-payment.test.ts`
      Mudança: tipar `pending_online` e `reserved`; criar o tipo `deliver-with-debt`. Converter D2a, D2b e D2c em `it`, com `protectPayments(est, 'completa')`. Separar o teste `online-payment.test.ts:87` por nível.
      Cobre: RF-06, RF-29, RNF-01, RNF-11, RNF-12
      Acceptance criteria: 0 deadlocks em todos os níveis; em `completa`, 0 casos acima do total; restam 0 `it.fails` desta feature.
      Testes: `tests/db/counter-payments.test.ts` — 100 repetições de cobrança online e recebimento presencial simultâneos sobre o mesmo valor, em cada nível
      Dependências: T52
      Risco: Médio

## Phase 23: Telas da equipe

Depende de: 13 e 22.
Migration: sem migration.
Riscos e rollback: valor sugerido errado; o banco recusa acima do disponível em `completa`. Voltar o app.
Complexidade: Média — 3 telas existentes.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

Antes de qualquer rollback, siga a regra de níveis de “Execution Phases” em PLAN.md.

- [ ] T54 — Comandas e PDV limitados ao disponível
      Arquivos: `src/app/e/[establishmentId]/comandas/page.tsx`, `src/app/e/[establishmentId]/comandas/pay.tsx`, `src/app/e/[establishmentId]/pdv/sale.tsx`, `tests/e2e/payments.spec.ts`
      Mudança: no nível `completa`, trocar o aviso da T34 por limite: sugerir só o disponível e explicar a recusa. Em qualquer nível, mostrar o saldo por estorno em separado, fora da sugestão, com as opções de dono e gerente.
      Cobre: UI-03, UI-08
      Acceptance criteria: a tela não sugere cancelar item para dar cortesia.
      Testes: `tests/e2e/payments.spec.ts` — R$ 40,00 com R$ 30,00 reservados sugere R$ 10,00 em `completa` e mantém a sugestão atual em `online`
      Dependências: T53
      Risco: Médio

- [ ] T55 — Entregas com pagamento em confirmação
      Arquivos: `src/app/e/[establishmentId]/entregas/deliveries.tsx`, `src/features/delivery/board.ts`, `src/features/delivery/types.ts`, `tests/e2e/delivery.spec.ts`
      Mudança: no nível `completa`, mostrar "Pagamento online em confirmação. Não cobre de novo", sem formas de recebimento para o valor reservado. Dono e gerente veem "Entregar com pendência". Saldo por estorno aparece em separado, com a orientação de falar com dono ou gerente antes de cobrar. O entregador continua sem opção de cancelar Pix.
      Cobre: UI-08, UI-10, RF-29, RF-25
      Acceptance criteria: entrega sem cobrança não resolvida e sem saldo por estorno continua recebendo na porta como hoje.
      Testes: `tests/e2e/delivery.spec.ts` — visão do entregador, do garçom e do dono, nos 2 níveis
      Dependências: T54
      Risco: Baixo

## Phase 24: Métricas, alertas e nível `completa`

Depende de: 11, 14 a 20, 22 e 23.
Migration: `20261227000020_payment_metrics.sql`. Funções novas e `staff_feed` com a mesma assinatura; nenhum nível muda.
Riscos e rollback: consulta pesada na leitura de 3 em 3 segundos, ou comanda bloqueada ao subir. Alertas usam índices das pendências abertas, e a lista de P11 é conferida antes. Descer para `online` e, se preciso, voltar o app.
Complexidade: Alta — muitas contagens e a porta de entrada do bloqueio no caixa.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

Antes de qualquer rollback, siga a regra de níveis de “Execution Phases” em PLAN.md.

- [ ] T56 — Métricas e alertas no banco
      Arquivos: `db/migrations/20261227000020_payment_metrics.sql`, `src/features/push/input.ts`, `tests/db/payment-metrics.test.ts`
      Mudança: criar `public.payment_metrics(est)` para dono e gerente e `public.platform_payment_health()` para o admin da plataforma, só com contagens, idades e situação do agendador. Prejuízo, cortesia, pendência e recuperação ficam em campos separados. `staff_feed` ganha 1 chave por condição de RF-38. O atraso é 2 vezes a frequência mais a variação, calculado na leitura.
      Cobre: RF-37, RF-38, RF-24, RNF-05
      Acceptance criteria: nenhum valor, nome, mesa ou WhatsApp chega à plataforma.
      Testes: `tests/db/payment-metrics.test.ts` — cenário com números conhecidos, agendador parado, com erro e desligado, condição repetida com 1 chave
      Dependências: T55
      Risco: Médio

- [ ] T57 — Nível `completa` liberado
      Arquivos: `db/migrations/20261227000020_payment_metrics.sql`, `tests/db/payment-protection.test.ts`
      Mudança: na mesma migration, permitir `completa` em `set_payment_level`, só a partir de `online`. Criar `public.over_reserved_tabs(est)`: dono e gerente veem as comandas abertas em que pago + reservado passa do total; a plataforma vê só a quantidade. `payment_level_status` passa a listar as condições extras. A lista conferida e a versão publicada exigem confirmação expressa, gravada na auditoria.
      Cobre: RF-41, RF-24, RNF-05, RNF-13
      Acceptance criteria: a migration não muda o nível de nenhum estabelecimento.
      Testes: `tests/db/payment-protection.test.ts` — pular de `desligada` para `completa` recusado, sem confirmação recusado, descer para `online` e `desligada` com cobranças abertas, regra de cada nível depois da mudança
      Dependências: T56
      Risco: Alto — bloqueia caixa, PDV e entrega

- [ ] T58 — Métricas e nível nas telas
      Arquivos: `src/app/e/[establishmentId]/pagamentos/page.tsx`, `src/app/e/[establishmentId]/pagamentos/metrics.tsx`, `src/app/plataforma/page.tsx`, `src/app/plataforma/actions.ts`, `tests/e2e/payments.spec.ts`
      Mudança: mostrar métricas e a lista da T57 ao dono e ao gerente, a saúde do agendador na Plataforma e a subida para `completa` com as confirmações.
      Cobre: RF-37, RF-38, RF-41, RNF-17
      Acceptance criteria: cortesia nunca aparece somada a prejuízo; a tela continua dizendo que é avaliação controlada.
      Testes: `tests/e2e/payments.spec.ts` — falha do agendador aparece na Plataforma sem execução recente; admin sobe de `online` para `completa`
      Dependências: T57
      Risco: Baixo

- [ ] T59 — Documentação da proteção completa
      Arquivos: `README.md`, `docs/agents/domain_rules.md`, `docs/agents/data_model.md`, `docs/agents/api_contracts.md`
      Mudança: atualizar baixa, excedente, estorno, código entre aparelhos, regras do nível `completa` e rollback por nível.
      Cobre: RNF-16, RNF-14
      Acceptance criteria: a documentação separa implementado, limitação e recomendação.
      Testes: `tests/unit/promises.test.ts` — continua verde
      Dependências: T58
      Risco: Baixo

## Phase 25: Relatórios

Depende de: 16, 17, 18 e 19.
Migration: `20261227000021_money_report.sql`. `sales_report` com a mesma assinatura e 1 chave nova no JSON.
Riscos e rollback: dupla contagem; testes por período. Voltar o app esconde o bloco novo.
Complexidade: Média — consulta financeira por data.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

Antes de qualquer rollback, siga a regra de níveis de “Execution Phases” em PLAN.md.

- [ ] T60 — Relatório financeiro separado
      Arquivos: `db/migrations/20261227000021_money_report.sql`, `tests/db/money-report.test.ts`
      Mudança: acrescentar a `sales_report` um bloco com bruto, devolvido, líquido, em contestação, contestação a conferir, excedente, destinado, pendente, prejuízo, cortesia e recuperação por classificação de origem. Pagamento anulado por reversão não conta. Recuperação entra na data de `settled_at` ou, sem ela, na do registro. As chaves atuais não mudam.
      Cobre: RF-34, RF-35, RF-44, RF-24
      Acceptance criteria: nenhuma linha soma prejuízo e cortesia; o bruto de período anterior não muda por estorno.
      Testes: `tests/db/money-report.test.ts` — R$ 100,00 bruto e R$ 60,00 líquido, R$ 30,00 de prejuízo e R$ 12,00 de cortesia em linhas separadas, baixa em março e recuperação em abril, comissão igual
      Dependências: T59
      Risco: Alto — número financeiro

- [ ] T61 — Relatório na tela
      Arquivos: `src/features/reports/types.ts`, `src/features/reports/reports.tsx`, `tests/e2e/payments.spec.ts`
      Mudança: mostrar o bloco financeiro com rótulos distintos e "a conferir" onde o valor faltar.
      Cobre: RF-34, RF-35
      Acceptance criteria: contestação em andamento ou a conferir não aparece como perda.
      Testes: `tests/e2e/payments.spec.ts` — dono vê as linhas; garçom não vê
      Dependências: T60
      Risco: Baixo

## Phase 26: Webhook

Depende de: 11, 14, 18 e 24. Nenhuma fase depende dela.
Migration: `20261227000022_payment_notices.sql`. Tabelas internas e funções redefinidas com a mesma assinatura.
Riscos e rollback: aviso não chegar para contas OAuth (NC-08), ou volume alto de avisos falsos. Remover a URL no painel do Mercado Pago ou voltar o app; o agendador continua, e o nível não precisa descer. Estorno de cobrança aprovada volta a não ser detectado.
Complexidade: Alta — assinatura, avisos repetidos e consulta de cobrança encerrada.

Leia em `.spec/features/pagamentos-duplicados-mercado-pago/` os requisitos citados de SPEC.md e as tarefas desta fase em PLAN.md. Siga AGENTS.md. Use apenas serviços locais e o Mercado Pago simulado. Aplique migrations só em banco local confirmado. Não publique nem ative a proteção.

Antes de qualquer rollback, siga a regra de níveis de “Execution Phases” em PLAN.md.

- [ ] T62 — Registro de avisos autênticos e contador de recusados
      Arquivos: `db/migrations/20261227000022_payment_notices.sql`, `tests/db/payment-notices.test.ts`
      Mudança: criar `private.payment_notices`, sem o corpo bruto, e `private.save_notice`, que localiza pela referência e confere a conta de origem. Aviso autêntico sem cobrança correspondente fica gravado sem valor e sem estabelecimento, e não muda nada. `claim_unresolved` e `claim_batch` incluem cobrança com aviso pendente, inclusive aprovada ou "não cobrado" há mais de 30 dias. Falha de consulta mantém o aviso pendente. Criar `private.webhook_rejects`, com 1 linha por janela de 1 h para toda a plataforma, e a função que soma um lote e para em 60 gravações por janela, marcando a contagem como mínima. `platform_payment_health` ganha as 2 contagens.
      Cobre: RF-21, RF-15, RF-20, RF-40, RF-44, RF-24, RF-37, RNF-05
      Acceptance criteria: cobrança aprovada sem aviso não entra no lote; o contador não tem coluna para id, IP, corpo nem assinatura.
      Testes: `tests/db/payment-notices.test.ts` — repetido, fora de ordem, conta de outro estabelecimento, cobrança desconhecida, falha e nova tentativa, teto de 60 gravações com chamadas simultâneas
      Dependências: T61
      Risco: Alto — reabre consulta de cobrança encerrada

- [ ] T63 — Rota do webhook
      Arquivos: `src/app/mercado-pago/avisos/route.ts`, `src/features/online-payment/webhook.ts`, `src/env.ts`, `src/middleware.ts`, `.env.example`, `tests/db/payment-notices.test.ts`, `tests/unit/webhook.test.ts`
      Mudança: conferir HMAC-SHA256 em tempo constante com `data.id` da query, omitindo par ausente e sem recusar por tolerância de `ts`. Autêntico: gravar, responder 200 e consultar depois da resposta. Inválido: responder 401, somar em memória e gravar em lotes no contador, com log limitado que leva só código e contagem. Corpo limitado; situação do corpo nunca usada como prova.
      Cobre: RF-21, CT-02, RNF-06, RNF-07, RNF-08, RNF-12
      Acceptance criteria: assinatura inválida não consulta o Mercado Pago nem deixa registro individual no banco ou no log; a resposta não distingue cobrança desconhecida.
      Testes: `tests/unit/webhook.test.ts` — assinatura ausente, errada e certa, `ts` em segundos e milissegundos; `tests/db/payment-notices.test.ts` — 1.000 avisos inválidos deixam 1 linha e até 60 gravações, 413, 500 antes de gravar, API parada, mesmo crédito e mesma contestação por webhook, agendador e tela
      Dependências: T62
      Risco: Alto — rota pública que dispara consulta

- [ ] T64 — Contagens do webhook na Plataforma
      Arquivos: `src/app/plataforma/page.tsx`, `tests/e2e/payments.spec.ts`
      Mudança: mostrar avisos recusados por janela, com "ou mais" no teto, e avisos autênticos sem cobrança correspondente.
      Cobre: RF-37, RF-21
      Acceptance criteria: nenhum valor, id ou estabelecimento aparece nessas contagens.
      Testes: `tests/e2e/payments.spec.ts` — admin vê as contagens; dono não vê
      Dependências: T63
      Risco: Baixo

- [ ] T65 — Conferência de produção documentada
      Arquivos: `README.md`, `docs/agents/api_contracts.md`, `docs/agents/architecture.md`, `docs/agents/domain_rules.md`
      Mudança: criar a seção "Portão de produção" com 3 itens de conferência (webhook com conta OAuth, estados de contestação e campos de valor e conta recebedora, saída dos planos gratuitos), cada um com espaço para data, responsável e evidência, todos marcados como pendentes. Documentar o webhook e o que fazer se NC-08 não se confirmar.
      Cobre: RNF-17, RNF-11, RNF-13
      Acceptance criteria: o documento não declara nenhuma condição cumprida.
      Testes: `tests/db/payment-duplicates.test.ts` — busca confirma 0 `it.fails` desta feature
      Dependências: T64
      Risco: Baixo
